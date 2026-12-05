/**
 * Parabéns no WhatsApp (molde CliniCar, 28/11/2026).
 *
 * Uma vez por dia, a partir da hora configurada (padrão 9h), manda a mensagem de
 * aniversário para quem faz anos hoje. Vale também em fim de semana e feriado.
 * Respeita: WhatsApp ativo e conectado, parabéns ligado e o paciente aceitar.
 * Quem nasceu em 29/02 recebe em 28/02 nos anos que não são bissextos.
 */
import type { Database } from "better-sqlite3";
import { getDb } from "../db/index.js";
import { hojeIsoLocal } from "../lib/diasUteis.js";
import { primeiroNome } from "../lib/nomes.js";
import { getStatus } from "../whatsapp/cliente.js";
import { enviarMensagemWhatsApp, formatarTemplate, getConfigWhatsApp } from "./whatsappService.js";

export const TEMPLATE_ANIVERSARIO_PADRAO =
  "Olá {nome}! A equipe da {clinica} deseja a você um feliz aniversário, com muita saúde e alegria. 🎉";

const CHAVE_ULTIMO_DIA = "whatsapp_aniversario_ultimo_dia";
const CHAVE_HORA = "whatsapp_hora_aniversario";
/** Pausa entre mensagens: evita o WhatsApp tratar como disparo em massa. */
const PAUSA_MS = 4000;

function meta(chave: string, db: Database): string {
  const r = db.prepare(`SELECT valor FROM app_meta WHERE chave = ?`).get(chave) as
    | { valor: string }
    | undefined;
  return String(r?.valor ?? "").trim();
}

function gravarMeta(chave: string, valor: string, db: Database): void {
  db.prepare(
    `INSERT INTO app_meta (chave, valor) VALUES (?, ?)
     ON CONFLICT(chave) DO UPDATE SET valor = excluded.valor`,
  ).run(chave, valor);
}

export function horaEnvioAniversario(db: Database = getDb()): number {
  const n = Number(meta(CHAVE_HORA, db));
  return Number.isInteger(n) && n >= 6 && n <= 20 ? n : 9;
}

export function salvarHoraEnvioAniversario(hora: number, db: Database = getDb()): void {
  gravarMeta(CHAVE_HORA, String(hora), db);
}

function bissexto(ano: number): boolean {
  return (ano % 4 === 0 && ano % 100 !== 0) || ano % 400 === 0;
}

export type Aniversariante = {
  id: number;
  nome: string;
  telefone: string;
  data_nasc: string;
  idade: number | null;
  ja_enviado: number;
};

/** Aniversariantes do dia (data_nasc AAAA-MM-DD), com telefone e que aceitam a mensagem. */
export function listarAniversariantes(dia: string = hojeIsoLocal(), db: Database = getDb()): Aniversariante[] {
  const [anoS, mes, d] = dia.split("-");
  const ano = Number(anoS);
  const datas = [`${mes}-${d}`];
  if (mes === "02" && d === "28" && !bissexto(ano)) datas.push("02-29");
  const rows = db
    .prepare(
      `SELECT p.id, p.nome, p.telefone, p.data_nasc,
              EXISTS (
                SELECT 1 FROM log_whatsapp l
                WHERE l.paciente_id = p.id AND l.tipo = 'aniversario'
                  AND l.status = 'enviado' AND date(l.created_at) = ?
              ) AS ja_enviado
       FROM pacientes p
       WHERE p.data_nasc IS NOT NULL AND length(p.data_nasc) >= 10
         AND (
           CASE WHEN substr(p.data_nasc, 3, 1) = '/'
                THEN substr(p.data_nasc, 4, 2) || '-' || substr(p.data_nasc, 1, 2) -- DD/MM/AAAA
                ELSE substr(p.data_nasc, 6, 5)                                      -- AAAA-MM-DD
           END
         ) IN (${datas.map(() => "?").join(",")})
         AND COALESCE(p.aceita_aniversario, 1) = 1
         AND p.telefone IS NOT NULL AND TRIM(p.telefone) != ''
       ORDER BY p.nome COLLATE NOCASE`,
    )
    .all(dia, ...datas) as Omit<Aniversariante, "idade">[];
  return rows.map((r) => {
    const nasc = Number(r.data_nasc.includes("/") ? r.data_nasc.slice(6, 10) : r.data_nasc.slice(0, 4));
    return { ...r, idade: Number.isFinite(nasc) && nasc > 1900 ? ano - nasc : null };
  });
}

function nomeClinica(db: Database): string {
  const r = db.prepare(`SELECT nome FROM clinica ORDER BY id LIMIT 1`).get() as { nome: string } | undefined;
  return String(r?.nome ?? "").trim() || "clínica";
}

/**
 * Manda os parabéns de hoje (só para quem ainda não recebeu hoje).
 * `forcar` = botão "Enviar agora" (ignora hora e marca do dia).
 */
export async function enviarAniversariosDoDia(
  opts: { forcar?: boolean } = {},
  db: Database = getDb(),
): Promise<{ enviados: number; erros: number; ignorado?: string }> {
  const cfg = getConfigWhatsApp(db) as ReturnType<typeof getConfigWhatsApp> & {
    aniversario_ativo?: number;
    template_aniversario?: string | null;
  };
  if (!cfg.ativo) return { enviados: 0, erros: 0, ignorado: "whatsapp_desativado" };
  if (!cfg.aniversario_ativo) return { enviados: 0, erros: 0, ignorado: "parabens_desligado" };
  if (getStatus().status !== "conectado") return { enviados: 0, erros: 0, ignorado: "desconectado" };

  const hoje = hojeIsoLocal();
  if (!opts.forcar) {
    if (meta(CHAVE_ULTIMO_DIA, db) === hoje) return { enviados: 0, erros: 0, ignorado: "ja_rodou_hoje" };
    const h = new Date().getHours();
    if (h < horaEnvioAniversario(db) || h >= 21) return { enviados: 0, erros: 0, ignorado: "fora_do_horario" };
  }

  const template = String(cfg.template_aniversario ?? "").trim() || TEMPLATE_ANIVERSARIO_PADRAO;
  const clinica = nomeClinica(db);
  let enviados = 0;
  let erros = 0;
  const lista = listarAniversariantes(hoje, db).filter((a) => !a.ja_enviado);
  for (const [i, a] of lista.entries()) {
    const texto = formatarTemplate(template, {
      nome: primeiroNome(a.nome),
      nome_completo: a.nome,
      clinica,
      idade: a.idade != null ? String(a.idade) : "",
    });
    const logId = Number(
      db
        .prepare(
          `INSERT INTO log_whatsapp (agendamento_id, paciente_id, telefone, mensagem, status, tipo)
           VALUES (NULL, ?, ?, ?, 'pendente', 'aniversario')`,
        )
        .run(a.id, a.telefone, texto).lastInsertRowid,
    );
    try {
      await enviarMensagemWhatsApp(a.telefone, texto, db);
      db.prepare(`UPDATE log_whatsapp SET status = 'enviado' WHERE id = ?`).run(logId);
      enviados++;
    } catch {
      db.prepare(`UPDATE log_whatsapp SET status = 'erro' WHERE id = ?`).run(logId);
      erros++;
    }
    if (i < lista.length - 1) await new Promise((r) => setTimeout(r, PAUSA_MS));
  }
  gravarMeta(CHAVE_ULTIMO_DIA, hoje, db);
  return { enviados, erros };
}

/** Chamado pelo cron do WhatsApp a cada 15 min; nunca derruba o sistema. */
export async function tickAniversario(): Promise<void> {
  try {
    const r = await enviarAniversariosDoDia();
    if (r.enviados > 0 || r.erros > 0) {
      console.log(`[whatsapp-aniversario] ${r.enviados} enviado(s), ${r.erros} erro(s)`);
    }
  } catch (e) {
    console.error("[whatsapp-aniversario]", e);
  }
}
