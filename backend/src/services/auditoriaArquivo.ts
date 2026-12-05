/**
 * Arquivo da auditoria (28/11/2026).
 *
 * O banco principal guarda só os últimos 2 anos de `auditoria` e `log_acesso`.
 * O que for mais antigo vai para um arquivo por ano em data/auditoria-arquivo/auditoria-AAAA.db
 * (nada é apagado — prontuário e registro de acesso têm guarda longa). A tela de Auditoria
 * consulta esses arquivos quando o período pedido é mais antigo que 2 anos.
 * Roda ao abrir o sistema e uma vez por dia.
 */
import fs from "node:fs";
import path from "node:path";
import type Database from "better-sqlite3";
import { config } from "../config.js";
import { getDb } from "../db/index.js";

/** Anos mantidos no banco principal. */
export const ANOS_NO_BANCO = 2;
export const PASTA_ARQUIVO_AUDITORIA = path.join(config.dataDir, "auditoria-arquivo");
/** Limite do SQLite para bancos anexados (10) com folga. */
const MAX_ARQUIVOS_CONSULTA = 8;

export function arquivoDoAno(ano: string): string {
  return path.join(PASTA_ARQUIVO_AUDITORIA, `auditoria-${ano}.db`);
}

function esquema(alias: string): string {
  return `
    CREATE TABLE IF NOT EXISTS ${alias}.auditoria (
      id INTEGER PRIMARY KEY,
      entidade TEXT,
      entidade_id INTEGER,
      acao TEXT NOT NULL,
      usuario_id INTEGER,
      paciente_id INTEGER,
      antes_json TEXT,
      depois_json TEXT,
      detalhe TEXT,
      ip TEXT,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS ${alias}.log_acesso (
      id INTEGER PRIMARY KEY,
      usuario_id INTEGER,
      paciente_id INTEGER,
      acao TEXT NOT NULL,
      detalhe TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS ${alias}.idx_arq_auditoria_data ON auditoria (created_at);
    CREATE INDEX IF NOT EXISTS ${alias}.idx_arq_auditoria_paciente ON auditoria (paciente_id);
    CREATE INDEX IF NOT EXISTS ${alias}.idx_arq_log_data ON log_acesso (created_at);
    CREATE INDEX IF NOT EXISTS ${alias}.idx_arq_log_paciente ON log_acesso (paciente_id);
  `;
}

/** Data de corte: registros antes dela saem do banco principal. */
export function dataCorteAuditoria(db: Database.Database = getDb()): string {
  return (
    db.prepare(`SELECT date('now', 'localtime', ?) AS d`).get(`-${ANOS_NO_BANCO} years`) as { d: string }
  ).d;
}

/**
 * Move para os arquivos anuais o que tiver mais de 2 anos. Devolve quantas linhas saíram.
 * Nunca derruba o sistema: em erro, desfaz o ano em andamento e tenta de novo no dia seguinte.
 */
export function arquivarAuditoriaAntiga(db: Database.Database = getDb()): number {
  const corte = `${dataCorteAuditoria(db)} 00:00:00`;
  const anos = (
    db
      .prepare(
        `SELECT DISTINCT substr(created_at, 1, 4) AS ano FROM auditoria WHERE created_at < ?
         UNION
         SELECT DISTINCT substr(created_at, 1, 4) AS ano FROM log_acesso WHERE created_at < ?`,
      )
      .all(corte, corte) as { ano: string }[]
  )
    .map((r) => r.ano)
    .filter((a) => /^\d{4}$/.test(a));
  if (anos.length === 0) return 0;

  fs.mkdirSync(PASTA_ARQUIVO_AUDITORIA, { recursive: true });
  let movidas = 0;
  for (const ano of anos) {
    db.prepare(`ATTACH DATABASE ? AS arq_mov`).run(arquivoDoAno(ano));
    try {
      db.exec(esquema("arq_mov"));
      const ini = `${ano}-01-01 00:00:00`;
      const fim = `${Number(ano) + 1}-01-01 00:00:00`;
      movidas += db.transaction(() => {
        db.prepare(
          `INSERT OR IGNORE INTO arq_mov.auditoria
             (id, entidade, entidade_id, acao, usuario_id, paciente_id, antes_json, depois_json, detalhe, ip, created_at)
           SELECT id, entidade, entidade_id, acao, usuario_id, paciente_id, antes_json, depois_json, detalhe, ip, created_at
           FROM auditoria WHERE created_at < ? AND created_at >= ? AND created_at < ?`,
        ).run(corte, ini, fim);
        db.prepare(
          `INSERT OR IGNORE INTO arq_mov.log_acesso (id, usuario_id, paciente_id, acao, detalhe, created_at)
           SELECT id, usuario_id, paciente_id, acao, detalhe, created_at
           FROM log_acesso WHERE created_at < ? AND created_at >= ? AND created_at < ?`,
        ).run(corte, ini, fim);
        // Só apaga do principal o que comprovadamente está no arquivo.
        const a = db
          .prepare(
            `DELETE FROM auditoria WHERE created_at < ? AND created_at >= ? AND created_at < ?
               AND id IN (SELECT id FROM arq_mov.auditoria)`,
          )
          .run(corte, ini, fim).changes;
        const l = db
          .prepare(
            `DELETE FROM log_acesso WHERE created_at < ? AND created_at >= ? AND created_at < ?
               AND id IN (SELECT id FROM arq_mov.log_acesso)`,
          )
          .run(corte, ini, fim).changes;
        return a + l;
      })();
    } finally {
      db.prepare(`DETACH DATABASE arq_mov`).run();
    }
  }
  return movidas;
}

/** Arquivos anuais que cobrem o período (só quando o período alcança antes do corte). */
export function arquivosParaPeriodo(
  de: string | undefined,
  ate: string | undefined,
  db: Database.Database = getDb(),
): string[] {
  const corte = dataCorteAuditoria(db);
  if (de && de >= corte) return [];
  if (ate && ate < "1900-01-01") return [];
  if (!fs.existsSync(PASTA_ARQUIVO_AUDITORIA)) return [];
  const anoDe = de ? de.slice(0, 4) : "0000";
  const anoAte = ate ? ate.slice(0, 4) : "9999";
  return fs
    .readdirSync(PASTA_ARQUIVO_AUDITORIA)
    .map((n) => /^auditoria-(\d{4})\.db$/.exec(n)?.[1])
    .filter((a): a is string => Boolean(a) && a! >= anoDe && a! <= anoAte)
    .sort()
    .reverse()
    .slice(0, MAX_ARQUIVOS_CONSULTA)
    .map(arquivoDoAno);
}

/** Abre ao iniciar e uma vez por dia. VACUUM só na abertura e se saiu muita coisa. */
export function iniciarArquivamentoAuditoria(): void {
  const rodar = (naAbertura: boolean) => {
    try {
      const db = getDb();
      const n = arquivarAuditoriaAntiga(db);
      if (n > 0) {
        console.log(`[auditoria] ${n} registro(s) com mais de ${ANOS_NO_BANCO} anos foram para ${PASTA_ARQUIVO_AUDITORIA}`);
        if (naAbertura && n >= 20000) {
          db.exec("VACUUM");
          console.log("[auditoria] banco compactado (VACUUM).");
        }
      }
    } catch (err) {
      console.warn("[auditoria] arquivamento falhou (tenta de novo amanhã):", err instanceof Error ? err.message : err);
    }
  };
  rodar(true);
  setInterval(() => rodar(false), 24 * 60 * 60 * 1000).unref();
}
