/**
 * Contas de pacientes — visão gerencial só de leitura.
 * Não grava, não altera status e não mexe em pagamento.
 * Receber continua na tela da conta (/cobranca/contas/:id).
 *
 * Saldo segue a Cobrança daqui: isento, convênio a faturar, paga e cancelada
 * não têm saldo do paciente. Glosa abate o saldo. Estorno não fica na linha
 * do pagamento: a linha sai de conta_pagamentos e o registro vai para
 * conta_pagamentos_estornados.
 *
 * Vencido: saldo em aberto de conta com data anterior a hoje.
 */
import type Database from "better-sqlite3";
import { getDb } from "../db/index.js";
import { AppError } from "../utils/appError.js";

export type SituacaoFiltro = "abertas" | "vencidas" | "pagas" | "convenio" | "todas";

export type FiltroFinanceiro = {
  busca?: string;
  situacao?: SituacaoFiltro;
  de?: string;
  ate?: string;
  medico_id?: number;
  convenio_id?: number;
  paciente_id?: number;
};

export type LinhaConta = {
  id: number;
  paciente_id: number;
  paciente_nome: string;
  paciente_telefone: string | null;
  data: string;
  hora: string | null;
  descricao: string;
  medico_nome: string | null;
  convenio_nome: string;
  convenio_tipo: string | null;
  status: string;
  liquido_centavos: number;
  pago_centavos: number;
  glosa_centavos: number;
  saldo_centavos: number;
  vencido: boolean;
  atraso_centavos: number;
  dias_atraso: number;
};

export type LinhaPaciente = {
  paciente_id: number;
  paciente_nome: string;
  paciente_telefone: string | null;
  contas: number;
  total_centavos: number;
  pago_centavos: number;
  saldo_centavos: number;
  atraso_centavos: number;
  dias_atraso: number;
  ultima_data: string;
};

export type TotaisFinanceiro = {
  a_receber_centavos: number;
  vencido_centavos: number;
  a_faturar_centavos: number;
  recebido_centavos: number;
  pacientes_devendo: number;
};

const SEM_SALDO = ["isento", "a_faturar_convenio", "pago", "cancelada"];

function hoje(db: Database.Database): string {
  return (db.prepare("SELECT date('now','localtime') AS d").get() as { d: string }).d;
}

function diasEntre(de: string, ate: string): number {
  const a = Date.UTC(+de.slice(0, 4), +de.slice(5, 7) - 1, +de.slice(8, 10));
  const b = Date.UTC(+ate.slice(0, 4), +ate.slice(5, 7) - 1, +ate.slice(8, 10));
  return Math.max(0, Math.round((b - a) / 86_400_000));
}

function soDigitos(v: string): string {
  return v.replace(/\D/g, "");
}

type Row = {
  id: number;
  paciente_id: number;
  paciente_nome: string;
  paciente_telefone: string | null;
  data: string;
  hora: string | null;
  status: string;
  valor_desconto_centavos: number;
  glosa_centavos: number;
  bruto_centavos: number;
  pago_centavos: number;
  itens_nomes: string | null;
  medico_nome: string | null;
  convenio_nome: string | null;
  convenio_tipo: string | null;
};

function saldo(status: string, liquido: number, pago: number, glosa: number): number {
  if (SEM_SALDO.includes(status)) return 0;
  return Math.max(0, liquido - pago - glosa);
}

function carregar(f: FiltroFinanceiro, db: Database.Database): LinhaConta[] {
  const where: string[] = ["c.status <> 'cancelada'"];
  const args: (string | number)[] = [];
  if (f.paciente_id) {
    where.push("c.paciente_id = ?");
    args.push(f.paciente_id);
  }
  const busca = f.busca?.trim();
  if (busca) {
    const dig = soDigitos(busca);
    const cond = ["p.nome LIKE ?"];
    args.push(`%${busca}%`);
    if (dig.length >= 3) {
      cond.push("replace(replace(replace(coalesce(p.cpf,''),'.',''),'-',''),' ','') LIKE ?");
      cond.push(
        "replace(replace(replace(replace(replace(coalesce(p.telefone,''),'(',''),')',''),'-',''),' ',''),'+','') LIKE ?",
      );
      args.push(`%${dig}%`, `%${dig}%`);
    }
    where.push(`(${cond.join(" OR ")})`);
  }
  if (f.de) {
    where.push("c.data >= ?");
    args.push(f.de);
  }
  if (f.ate) {
    where.push("c.data <= ?");
    args.push(f.ate);
  }
  if (f.convenio_id) {
    where.push("c.convenio_id = ?");
    args.push(f.convenio_id);
  }
  if (f.medico_id) {
    where.push("a.medico_id = ?");
    args.push(f.medico_id);
  }
  const rows = db
    .prepare(
      `SELECT c.id, c.paciente_id, p.nome AS paciente_nome, p.telefone AS paciente_telefone,
              c.data, a.hora, c.status,
              c.valor_desconto_centavos, COALESCE(c.glosa_centavos, 0) AS glosa_centavos,
              cv.nome AS convenio_nome, cv.tipo AS convenio_tipo,
              COALESCE((SELECT SUM(i.quantidade * i.valor_centavos) FROM conta_itens i
                         WHERE i.conta_id = c.id
                           AND i.status IN ('previsto', 'solicitado', 'realizado')), 0) AS bruto_centavos,
              COALESCE((SELECT SUM(pg.valor_centavos) FROM conta_pagamentos pg
                         WHERE pg.conta_id = c.id), 0) AS pago_centavos,
              (SELECT group_concat(nome, ', ') FROM
                 (SELECT pr.nome AS nome FROM conta_itens i
                    JOIN procedimentos pr ON pr.id = i.procedimento_id
                   WHERE i.conta_id = c.id AND i.status <> 'cancelado'
                   ORDER BY i.id LIMIT 3)) AS itens_nomes,
              um.nome AS medico_nome
         FROM contas_atendimento c
         JOIN pacientes p ON p.id = c.paciente_id
         LEFT JOIN convenios cv ON cv.id = c.convenio_id
         LEFT JOIN agendamentos a ON a.id = c.agendamento_id
         LEFT JOIN usuarios um ON um.id = a.medico_id
        WHERE ${where.join(" AND ")}
        ORDER BY c.data DESC, a.hora DESC, c.id DESC
        LIMIT 2000`,
    )
    .all(...args) as Row[];

  const dia = hoje(db);
  return rows.map((r) => {
    const liquido = Math.max(0, r.bruto_centavos - (r.valor_desconto_centavos ?? 0));
    const s = saldo(r.status, liquido, r.pago_centavos, r.glosa_centavos ?? 0);
    const vencido = s > 0 && r.data < dia;
    return {
      id: r.id,
      paciente_id: r.paciente_id,
      paciente_nome: r.paciente_nome,
      paciente_telefone: r.paciente_telefone,
      data: r.data,
      hora: r.hora ? r.hora.slice(0, 5) : null,
      descricao: r.itens_nomes ?? "Atendimento",
      medico_nome: r.medico_nome,
      convenio_nome: r.convenio_nome ?? "—",
      convenio_tipo: r.convenio_tipo,
      status: r.status,
      liquido_centavos: liquido,
      pago_centavos: r.pago_centavos,
      glosa_centavos: r.glosa_centavos ?? 0,
      saldo_centavos: s,
      vencido,
      atraso_centavos: vencido ? s : 0,
      dias_atraso: vencido ? diasEntre(r.data, dia) : 0,
    };
  });
}

function filtrarSituacao(lista: LinhaConta[], situacao: SituacaoFiltro | undefined): LinhaConta[] {
  switch (situacao ?? "abertas") {
    case "abertas":
      return lista.filter((c) => c.saldo_centavos > 0);
    case "vencidas":
      return lista.filter((c) => c.vencido);
    case "pagas":
      return lista.filter((c) => c.status === "pago" || (c.saldo_centavos === 0 && c.pago_centavos > 0));
    case "convenio":
      return lista.filter((c) => c.status === "a_faturar_convenio");
    default:
      return lista;
  }
}

function totaisDe(lista: LinhaConta[], f: FiltroFinanceiro, db: Database.Database): TotaisFinanceiro {
  const de = f.de ?? (f.ate ? "0000-01-01" : hoje(db));
  const ate = f.ate ?? (f.de ? "9999-12-31" : hoje(db));
  const ids = [...new Set(lista.map((c) => c.paciente_id))];
  const recebidoArgs: (string | number)[] = [de, ate];
  let recebidoCond = "";
  if (f.paciente_id) {
    recebidoCond = "AND c.paciente_id = ?";
    recebidoArgs.push(f.paciente_id);
  } else if (f.busca?.trim() || f.convenio_id || f.medico_id) {
    const contas = lista.map((c) => c.id);
    recebidoCond = contas.length ? `AND c.id IN (${contas.map(() => "?").join(",")})` : "AND 0";
    recebidoArgs.push(...contas);
  }
  const recebido = db
    .prepare(
      `SELECT COALESCE(SUM(pg.valor_centavos), 0) AS v
         FROM conta_pagamentos pg
         JOIN contas_atendimento c ON c.id = pg.conta_id
        WHERE c.status <> 'cancelada'
          AND date(pg.registrado_em) BETWEEN ? AND ? ${recebidoCond}`,
    )
    .get(...recebidoArgs) as { v: number };
  return {
    a_receber_centavos: lista.reduce((s, c) => s + c.saldo_centavos, 0),
    vencido_centavos: lista.reduce((s, c) => s + c.atraso_centavos, 0),
    a_faturar_centavos: lista
      .filter((c) => c.status === "a_faturar_convenio")
      .reduce((s, c) => s + c.liquido_centavos, 0),
    recebido_centavos: recebido.v,
    pacientes_devendo: ids.filter((id) => lista.some((c) => c.paciente_id === id && c.saldo_centavos > 0)).length,
  };
}

export function contasGerencial(
  f: FiltroFinanceiro = {},
  db: Database.Database = getDb(),
): { contas: LinhaConta[]; totais: TotaisFinanceiro } {
  const todas = carregar(f, db);
  return { contas: filtrarSituacao(todas, f.situacao), totais: totaisDe(todas, f, db) };
}

export function pacientesGerencial(
  f: FiltroFinanceiro = {},
  db: Database.Database = getDb(),
): { pacientes: LinhaPaciente[]; totais: TotaisFinanceiro } {
  const todas = carregar(f, db);
  const contas = filtrarSituacao(todas, f.situacao);
  const m = new Map<number, LinhaPaciente>();
  for (const c of contas) {
    const p = m.get(c.paciente_id) ?? {
      paciente_id: c.paciente_id,
      paciente_nome: c.paciente_nome,
      paciente_telefone: c.paciente_telefone,
      contas: 0,
      total_centavos: 0,
      pago_centavos: 0,
      saldo_centavos: 0,
      atraso_centavos: 0,
      dias_atraso: 0,
      ultima_data: c.data,
    };
    p.contas += 1;
    p.total_centavos += c.liquido_centavos;
    p.pago_centavos += c.pago_centavos;
    p.saldo_centavos += c.saldo_centavos;
    p.atraso_centavos += c.atraso_centavos;
    p.dias_atraso = Math.max(p.dias_atraso, c.dias_atraso);
    if (c.data > p.ultima_data) p.ultima_data = c.data;
    m.set(c.paciente_id, p);
  }
  const pacientes = [...m.values()].sort(
    (a, b) =>
      b.atraso_centavos - a.atraso_centavos ||
      b.saldo_centavos - a.saldo_centavos ||
      a.paciente_nome.localeCompare(b.paciente_nome, "pt-BR"),
  );
  return { pacientes, totais: totaisDe(todas, f, db) };
}

export type MovimentoExtrato = {
  data: string;
  tipo: "conta" | "pagamento" | "estorno";
  descricao: string;
  valor_centavos: number;
  forma: string | null;
  conta_id: number;
};

export type ExtratoPaciente = {
  paciente: { id: number; nome: string; telefone: string | null; cpf: string | null };
  totais: TotaisFinanceiro & { total_centavos: number; pago_total_centavos: number };
  contas: LinhaConta[];
  movimentos: MovimentoExtrato[];
};

export function extratoPaciente(pacienteId: number, db: Database.Database = getDb()): ExtratoPaciente {
  const paciente = db
    .prepare("SELECT id, nome, telefone, cpf FROM pacientes WHERE id = ?")
    .get(pacienteId) as ExtratoPaciente["paciente"] | undefined;
  if (!paciente) throw new AppError(404, "Paciente não encontrado.");
  const contas = carregar({ paciente_id: pacienteId }, db);
  const pagamentos = db
    .prepare(
      `SELECT pg.conta_id, pg.forma, pg.valor_centavos, pg.registrado_em
         FROM conta_pagamentos pg
         JOIN contas_atendimento c ON c.id = pg.conta_id
        WHERE c.paciente_id = ?`,
    )
    .all(pacienteId) as {
    conta_id: number;
    forma: string;
    valor_centavos: number;
    registrado_em: string;
  }[];
  const estornos = db
    .prepare(
      `SELECT e.conta_id, e.forma, e.valor_centavos, e.estornado_em, e.motivo
         FROM conta_pagamentos_estornados e
         JOIN contas_atendimento c ON c.id = e.conta_id
        WHERE c.paciente_id = ?`,
    )
    .all(pacienteId) as {
    conta_id: number;
    forma: string;
    valor_centavos: number;
    estornado_em: string;
    motivo: string;
  }[];
  const nomeConta = new Map(contas.map((c) => [c.id, c.descricao]));
  const movimentos: MovimentoExtrato[] = [
    ...contas.map((c) => ({
      data: c.data,
      tipo: "conta" as const,
      descricao: c.descricao,
      valor_centavos: c.liquido_centavos,
      forma: null,
      conta_id: c.id,
    })),
    ...pagamentos.map((p) => ({
      data: p.registrado_em,
      tipo: "pagamento" as const,
      descricao: `Pagamento — ${nomeConta.get(p.conta_id) ?? `conta ${p.conta_id}`}`,
      valor_centavos: p.valor_centavos,
      forma: p.forma,
      conta_id: p.conta_id,
    })),
    ...estornos.map((e) => ({
      data: e.estornado_em,
      tipo: "estorno" as const,
      descricao: `Estorno${e.motivo ? ` (${e.motivo})` : ""} — ${nomeConta.get(e.conta_id) ?? `conta ${e.conta_id}`}`,
      valor_centavos: e.valor_centavos,
      forma: e.forma,
      conta_id: e.conta_id,
    })),
  ].sort((a, b) => b.data.localeCompare(a.data));
  const base = totaisDe(contas, { paciente_id: pacienteId, de: "0000-01-01", ate: "9999-12-31" }, db);
  return {
    paciente,
    totais: {
      ...base,
      total_centavos: contas.reduce((s, c) => s + c.liquido_centavos, 0),
      pago_total_centavos: contas.reduce((s, c) => s + c.pago_centavos, 0),
    },
    contas,
    movimentos,
  };
}
