/**
 * Log de lentidão e rede (04/12/2026) — data/lentidao.log
 *
 * Para quando o terminal "trava": mostra se foi o SERVIDOR (pedido lento, servidor parado),
 * a REDE do servidor (cabo/Wi-Fi, roteador, internet) ou o TERMINAL (falhas que o próprio
 * navegador relata quando a conexão volta).
 *
 * Grava só o que importa (pedido > 2 s, servidor parado > 1,5 s, rede que caiu/voltou).
 * Não incha: passou de 1 MB, vira lentidao.old.log (substitui o anterior) — no máximo ~2 MB.
 */
import { execFile } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import type { NextFunction, Request, Response } from "express";
import { config } from "../config.js";

const ARQ = path.join(config.dataDir, "lentidao.log");
const ARQ_OLD = path.join(config.dataDir, "lentidao.old.log");
const MAX_BYTES = 1024 * 1024;
const LIMITE_PEDIDO_MS = 2000;
const LIMITE_TRAVA_MS = 1500;
/** Pedidos naturalmente demorados (não são lentidão). */
const IGNORAR = /^\/api\/(backup|transcricao|remoto|startup|whatsapp\/(novo-qr|logout))/;

function agora(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

export function escreverLentidao(texto: string): void {
  try {
    try {
      if (fs.statSync(ARQ).size > MAX_BYTES) fs.renameSync(ARQ, ARQ_OLD);
    } catch {
      /* ainda não existe */
    }
    fs.appendFileSync(ARQ, `[${agora()}] ${texto}\n`, "utf8");
  } catch {
    /* log nunca derruba o sistema */
  }
}

// ---------------------------------------------------------------- rede
type EstadoRede = { ips: string; gateway: boolean | null; internet: boolean | null };
let ultimoEstado: EstadoRede | null = null;
let checando: Promise<EstadoRede> | null = null;
let ultimaChecagemSob = 0;

function ipsLocais(): string {
  const out: string[] = [];
  for (const [nome, lista] of Object.entries(os.networkInterfaces())) {
    for (const i of lista ?? []) {
      if (i.family === "IPv4" && !i.internal) out.push(`${i.address} (${nome})`);
    }
  }
  return out.join(", ") || "nenhum";
}

function exec(cmd: string, args: string[], timeoutMs: number): Promise<{ ok: boolean; out: string }> {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: timeoutMs, windowsHide: true }, (err, stdout) =>
      resolve({ ok: !err, out: String(stdout ?? "") }),
    );
  });
}

/** Gateway padrão (roteador) — Windows: "route print". */
async function gatewayPadrao(): Promise<string | null> {
  if (process.platform !== "win32") return null;
  const r = await exec("route", ["print", "-4", "0.0.0.0"], 4000);
  const m = /^\s*0\.0\.0\.0\s+0\.0\.0\.0\s+(\d+\.\d+\.\d+\.\d+)/m.exec(r.out);
  return m ? m[1]! : null;
}

async function pingar(ip: string): Promise<boolean> {
  const r = await exec("ping", ["-n", "1", "-w", "1500", ip], 4000);
  return r.ok;
}

function conectaTcp(host: string, porta: number, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    const s = net.connect({ host, port: porta });
    const fim = (ok: boolean) => {
      s.destroy();
      resolve(ok);
    };
    s.setTimeout(timeoutMs, () => fim(false));
    s.once("connect", () => fim(true));
    s.once("error", () => fim(false));
  });
}

async function medirRede(): Promise<EstadoRede> {
  const ips = ipsLocais();
  const gw = await gatewayPadrao().catch(() => null);
  const gateway = gw ? await pingar(gw).catch(() => false) : null;
  const internet =
    (await conectaTcp("1.1.1.1", 53, 2500)) || (await conectaTcp("8.8.8.8", 53, 2500));
  return { ips, gateway, internet };
}

function descrever(e: EstadoRede): string {
  const g = e.gateway === null ? "roteador ?" : e.gateway ? "roteador OK" : "roteador SEM RESPOSTA";
  const i = e.internet ? "internet OK" : "internet FORA";
  return `IP do servidor: ${e.ips} | ${g} | ${i}`;
}

/** Mede a rede agora (uma medição por vez; reaproveita a que estiver em andamento). */
export function checarRedeAgora(): Promise<EstadoRede> {
  if (!checando) {
    checando = medirRede().finally(() => {
      checando = null;
    });
  }
  return checando;
}

async function rotinaRede(): Promise<void> {
  try {
    const e = await checarRedeAgora();
    if (!ultimoEstado) {
      escreverLentidao(`INÍCIO do monitor | ${descrever(e)}`);
    } else {
      const muda: string[] = [];
      if (e.ips !== ultimoEstado.ips) muda.push(`IP mudou: ${ultimoEstado.ips} → ${e.ips}`);
      if (e.gateway !== ultimoEstado.gateway && e.gateway !== null) {
        muda.push(e.gateway ? "roteador VOLTOU a responder" : "roteador PAROU de responder (rede local do servidor)");
      }
      if (e.internet !== ultimoEstado.internet) {
        muda.push(e.internet ? "internet VOLTOU" : "internet CAIU");
      }
      if (muda.length) escreverLentidao(`REDE: ${muda.join(" | ")} | ${descrever(e)}`);
    }
    ultimoEstado = e;
  } catch {
    /* ignore */
  }
}

/** Pedido lento: registra e anota como estava a rede naquele momento (no máx. 1 checagem / 10 s). */
function anotarRedeNaHora(): void {
  const t = Date.now();
  if (t - ultimaChecagemSob < 10000) return;
  ultimaChecagemSob = t;
  void checarRedeAgora().then((e) => escreverLentidao(`  └ rede nesse momento: ${descrever(e)}`));
}

// ---------------------------------------------------------------- pedidos lentos
function quem(req: Request): string {
  return req.usuario?.logado ? req.usuario.username || req.usuario.nome : "-";
}

function ipDe(req: Request): string {
  return String(req.ip ?? req.socket.remoteAddress ?? "").replace(/^::ffff:/, "") || "?";
}

export function lentidaoMiddleware() {
  return (req: Request, res: Response, next: NextFunction) => {
    const ini = Date.now();
    let registrado = false;
    const fechar = (concluido: boolean) => {
      if (registrado) return;
      registrado = true;
      const ms = Date.now() - ini;
      const caminho = (req.originalUrl || req.url).split("?")[0] ?? "";
      if (IGNORAR.test(caminho)) return;
      if (!concluido) {
        if (ms >= LIMITE_PEDIDO_MS) {
          escreverLentidao(
            `TERMINAL DESISTIU após ${(ms / 1000).toFixed(1)}s (conexão caiu/fechou): ${req.method} ${caminho} | terminal ${ipDe(req)} | usuário ${quem(req)}`,
          );
          anotarRedeNaHora();
        }
        return;
      }
      if (ms < LIMITE_PEDIDO_MS) return;
      escreverLentidao(
        `LENTO ${(ms / 1000).toFixed(1)}s: ${req.method} ${caminho} → ${res.statusCode} | terminal ${ipDe(req)} | usuário ${quem(req)}`,
      );
      anotarRedeNaHora();
    };
    res.on("finish", () => fechar(true));
    res.on("close", () => fechar(res.writableFinished));
    next();
  };
}

/** Falhas relatadas pelo próprio terminal (navegador), enviadas quando a conexão volta. */
export function registrarRelatoTerminal(
  req: Request,
  eventos: { quando: string; tipo: string; caminho: string; ms: number }[],
): void {
  for (const e of eventos.slice(0, 30)) {
    escreverLentidao(
      `TERMINAL ${ipDe(req)} relatou ${e.tipo === "falha" ? "FALHA DE CONEXÃO" : "LENTIDÃO"} às ${String(e.quando).slice(0, 19)} — ${String(e.caminho).slice(0, 120)} (${Math.round(Number(e.ms) || 0)} ms) | usuário ${quem(req)}`,
    );
  }
}

// ---------------------------------------------------------------- servidor parado
export function iniciarMonitorLentidao(): void {
  // Servidor travado: o relógio interno atrasa quando o processo fica parado.
  let esperado = Date.now() + 500;
  setInterval(() => {
    const atraso = Date.now() - esperado;
    if (atraso > LIMITE_TRAVA_MS) {
      escreverLentidao(
        `SERVIDOR PARADO por ${(atraso / 1000).toFixed(1)}s (processo ocupado ou PC lento/hibernando)`,
      );
    }
    esperado = Date.now() + 500;
  }, 500).unref();

  void rotinaRede();
  setInterval(() => void rotinaRede(), 30000).unref();
}
