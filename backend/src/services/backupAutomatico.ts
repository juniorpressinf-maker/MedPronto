import fs from "node:fs";
import path from "node:path";
import { config } from "../config.js";
import { getDb } from "../db/index.js";
import { hojeIsoLocal } from "../lib/diasUteis.js";
import { criarBackup } from "../utils/backup.js";

/**
 * Backup automático diário (zip igual ao backup manual: banco + uploads + WhatsApp + auditoria-arquivo).
 * - Roda 1x por dia, a partir da hora configurada, enquanto o servidor estiver ligado.
 * - Pasta padrão fica FORA de data\ (instalação completa e restauração apagam data\).
 * - Se a pasta escolhida falhar (pendrive/HD externo fora), salva na pasta padrão e avisa.
 * - Mantém só os N mais recentes (apaga apenas arquivos medpronto-auto-*.zip daquela pasta).
 */

const PREFIXO = "medpronto-auto-";
const INTERVALO_MS = 15 * 60 * 1000;
const RETENTAR_FALHA_MS = 60 * 60 * 1000;
const LIVRE_MINIMO = 200 * 1024 * 1024;

export const PASTA_PADRAO = path.join(path.dirname(config.dataDir), "backups", "automatico");

export type ConfigBackupAuto = {
  ativo: boolean;
  pasta: string; // "" = pasta padrão
  hora: number; // 0–23
  manter: number; // quantos arquivos guardar
};

function lerMeta(chave: string): string | null {
  const r = getDb().prepare(`SELECT valor FROM app_meta WHERE chave = ?`).get(chave) as
    | { valor: string }
    | undefined;
  return r ? String(r.valor) : null;
}

function gravarMeta(chave: string, valor: string): void {
  getDb()
    .prepare(
      `INSERT INTO app_meta (chave, valor) VALUES (?, ?)
       ON CONFLICT(chave) DO UPDATE SET valor = excluded.valor`,
    )
    .run(chave, valor);
}

export function getConfigBackupAuto(): ConfigBackupAuto {
  const hora = Number(lerMeta("backup_auto_hora") ?? "12");
  const manter = Number(lerMeta("backup_auto_manter") ?? "7");
  return {
    ativo: (lerMeta("backup_auto_ativo") ?? "1") === "1",
    pasta: (lerMeta("backup_auto_pasta") ?? "").trim(),
    hora: Number.isInteger(hora) && hora >= 0 && hora <= 23 ? hora : 12,
    manter: Number.isInteger(manter) && manter >= 1 ? manter : 7,
  };
}

/** Confere se a pasta serve para backup; cria se não existir. Lança erro com texto para o usuário. */
export function validarPastaBackup(pasta: string): string {
  const p = pasta.trim();
  if (!p) return PASTA_PADRAO;
  if (!path.isAbsolute(p)) {
    throw new Error("Informe o caminho completo da pasta (ex.: E:\\Backup MedPronto).");
  }
  const abs = path.resolve(p);
  const data = path.resolve(config.dataDir);
  const dentro = (a: string, b: string) =>
    a.toLowerCase() === b.toLowerCase() || a.toLowerCase().startsWith(b.toLowerCase() + path.sep);
  if (dentro(abs, data)) {
    throw new Error("Não use a pasta data do MedPronto: ela é apagada ao restaurar ou reinstalar.");
  }
  try {
    fs.mkdirSync(abs, { recursive: true });
    const teste = path.join(abs, `.teste-medpronto-${Date.now()}`);
    fs.writeFileSync(teste, "ok");
    fs.unlinkSync(teste);
  } catch {
    throw new Error(`Não consegui gravar em "${abs}". Confira se a unidade está conectada e com permissão.`);
  }
  return abs;
}

export function salvarConfigBackupAuto(cfg: ConfigBackupAuto): ConfigBackupAuto {
  const pasta = cfg.pasta.trim();
  if (pasta) validarPastaBackup(pasta);
  gravarMeta("backup_auto_ativo", cfg.ativo ? "1" : "0");
  gravarMeta("backup_auto_pasta", pasta ? path.resolve(pasta) : "");
  gravarMeta("backup_auto_hora", String(cfg.hora));
  gravarMeta("backup_auto_manter", String(cfg.manter));
  return getConfigBackupAuto();
}

function espacoLivre(pasta: string): number | null {
  try {
    const st = fs.statfsSync(pasta);
    return Number(st.bavail) * Number(st.bsize);
  } catch {
    return null;
  }
}

export function listarBackupsAuto(pasta: string) {
  try {
    return fs
      .readdirSync(pasta)
      .filter((f) => f.startsWith(PREFIXO) && f.endsWith(".zip"))
      .map((nome) => {
        const st = fs.statSync(path.join(pasta, nome));
        return { nome, tamanho: st.size, criado_em: st.mtime.toISOString() };
      })
      .sort((a, b) => b.nome.localeCompare(a.nome));
  } catch {
    return [];
  }
}

function limparAntigos(pasta: string, manter: number): void {
  for (const b of listarBackupsAuto(pasta).slice(manter)) {
    try {
      fs.unlinkSync(path.join(pasta, b.nome));
    } catch {
      /* ignore */
    }
  }
}

/** Unidades do servidor (Windows): C:, D:, E: (pendrive/HD externo)... com espaço livre. */
export function listarUnidades() {
  if (process.platform !== "win32") return [];
  const out: { letra: string; livre: number | null; total: number | null }[] = [];
  for (let c = 67; c <= 90; c++) {
    const raiz = `${String.fromCharCode(c)}:\\`;
    try {
      if (!fs.existsSync(raiz)) continue;
      const st = fs.statfsSync(raiz);
      out.push({
        letra: `${String.fromCharCode(c)}:`,
        livre: Number(st.bavail) * Number(st.bsize),
        total: Number(st.blocks) * Number(st.bsize),
      });
    } catch {
      /* unidade sem disco (leitor vazio etc.) */
    }
  }
  return out;
}

export function statusBackupAuto() {
  return {
    ultimo_em: lerMeta("backup_auto_ultimo_em"),
    ultimo_arquivo: lerMeta("backup_auto_ultimo_arquivo"),
    ultimo_aviso: lerMeta("backup_auto_ultimo_aviso") || null,
  };
}

let rodando = false;
let ultimaFalhaMs = 0;

export async function executarBackupAuto(): Promise<{
  ok: boolean;
  arquivo?: string;
  aviso?: string;
}> {
  if (rodando) return { ok: false, aviso: "Já existe um backup em andamento." };
  rodando = true;
  const cfg = getConfigBackupAuto();
  let aviso = "";
  try {
    let pasta = PASTA_PADRAO;
    if (cfg.pasta) {
      try {
        pasta = validarPastaBackup(cfg.pasta);
      } catch (e) {
        aviso = `Pasta escolhida indisponível (${cfg.pasta}); salvo na pasta padrão.`;
        pasta = PASTA_PADRAO;
        console.warn("[backup-auto]", e instanceof Error ? e.message : e);
      }
    }
    fs.mkdirSync(pasta, { recursive: true });
    const livre = espacoLivre(pasta);
    if (livre !== null && livre < LIVRE_MINIMO) {
      throw new Error(`Pouco espaço livre em ${pasta} (${Math.round(livre / 1048576)} MB).`);
    }

    const bk = await criarBackup({ incluirUploads: true, destDir: pasta, prefixo: PREFIXO });
    limparAntigos(pasta, cfg.manter);

    gravarMeta("backup_auto_ultimo_dia", hojeIsoLocal());
    gravarMeta("backup_auto_ultimo_em", new Date().toISOString());
    gravarMeta("backup_auto_ultimo_arquivo", bk.path);
    gravarMeta("backup_auto_ultimo_aviso", aviso);
    console.log(`[backup-auto] ok: ${bk.path}${aviso ? ` (${aviso})` : ""}`);
    return { ok: true, arquivo: bk.path, aviso: aviso || undefined };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    gravarMeta("backup_auto_ultimo_aviso", `Falhou em ${new Date().toLocaleString("pt-BR")}: ${msg}`);
    console.error("[backup-auto] falhou:", msg);
    ultimaFalhaMs = Date.now();
    return { ok: false, aviso: msg };
  } finally {
    rodando = false;
  }
}

async function tick(): Promise<void> {
  try {
    const cfg = getConfigBackupAuto();
    if (!cfg.ativo) return;
    if (lerMeta("backup_auto_ultimo_dia") === hojeIsoLocal()) return;
    if (new Date().getHours() < cfg.hora) return;
    if (Date.now() - ultimaFalhaMs < RETENTAR_FALHA_MS) return;
    await executarBackupAuto();
  } catch (e) {
    console.error("[backup-auto]", e);
  }
}

export function iniciarBackupAutomatico(): void {
  // Espera 2 min após abrir (não pesa no boot) e depois confere a cada 15 min.
  setTimeout(() => void tick(), 2 * 60 * 1000);
  setInterval(() => void tick(), INTERVALO_MS);
}
