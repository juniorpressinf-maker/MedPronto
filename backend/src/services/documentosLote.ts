import type { Request } from "express";
import { PDFDocument } from "pdf-lib";
import { usuarioTemModulo, type Modulo } from "../auth/modulos.js";
import type { Perfil } from "../auth/users.js";
import { getDb } from "../db/index.js";
import {
  gerarPdfAtestado,
  type DadosAtestado,
  gerarPdfRelatorio,
  gerarPdfConsulta,
  gerarPdfPedidoExame,
  gerarPdfReceita,
} from "./documentPdf.js";
import {
  enriquecerProntuarioFicha,
  FichaProntuarioError,
  prepararCamposConsultaPdf,
} from "./fichaProntuario.js";
import { isConsultaEncerrada } from "./consultaEncerrada.js";
import { carregarCorrecoesExame } from "./exameCategoria.js";
import { getDocumentoContext } from "./prontuarioAccess.js";

export type DocumentoLoteTipo =
  | "consulta"
  | "receita"
  | "atestado"
  | "pedido_exame"
  | "relatorio";

const LABEL: Record<DocumentoLoteTipo, string> = {
  consulta: "Consulta",
  receita: "Receita",
  atestado: "Atestado",
  pedido_exame: "Pedido de exame",
  relatorio: "Relatório / laudo",
};

function ctxFromRow(row: NonNullable<ReturnType<typeof getDocumentoContext>>) {
  return {
    clinica_nome: row.clinica_nome ?? "Consultório",
    clinica_telefone: row.clinica_telefone,
    clinica_endereco: row.clinica_endereco,
    clinica_cidade: row.clinica_cidade,
    clinica_uf: row.clinica_uf,
    clinica_logo: row.clinica_logo,
    medico_nome: row.medico_nome,
    medico_crm: row.medico_crm,
    paciente_nome: row.paciente_nome,
    paciente_nasc: row.paciente_nasc,
    paciente_cpf: row.paciente_cpf,
    data_emissao: row.data_atendimento,
    // Preferência do médico do prontuário: papel timbrado = sem cabeçalho da clínica.
    timbrado: row.impressao_timbrado
      ? { topo_mm: row.timbrado_topo_mm, rodape_mm: row.timbrado_rodape_mm }
      : null,
  };
}

function pode(req: Request, ...modulos: Modulo[]): boolean {
  const u = req.usuario!;
  const perfil = u.perfil as Perfil;
  return modulos.some((m) => usuarioTemModulo(u.id, perfil, m));
}

/** Todas as receitas do atendimento (com itens), na ordem em que foram feitas. */
function loadReceitas(prontuarioId: number) {
  const receitas = getDb()
    .prepare(`SELECT * FROM receitas WHERE prontuario_id = ? ORDER BY id`)
    .all(prontuarioId) as { id: number; observacoes: string | null }[];
  const out: { receita: { id: number; observacoes: string | null }; itens: unknown[] }[] = [];
  for (const receita of receitas) {
    const itens = getDb()
      .prepare(`SELECT * FROM receita_itens WHERE receita_id = ? ORDER BY id`)
      .all(receita.id);
    if (itens.length) out.push({ receita, itens });
  }
  return out;
}

async function pdfConsulta(prontuarioId: number): Promise<Buffer | null> {
  const row = getDb()
    .prepare(
      `SELECT pr.id, pr.agendamento_id, pr.retificacao_de_id, pr.retificacao_finalizada,
              pr.ficha_template_id, pr.template_snapshot_json, pr.dados_json,
              pr.queixa_principal, pr.anamnese, pr.exame_fisico, pr.hipotese_diagnostica,
              pr.cid_codigo, pr.cid_descricao, pr.conduta, pr.plano,
              pr.retorno_dias, pr.retorno_ate
       FROM prontuarios pr WHERE pr.id = ?`,
    )
    .get(prontuarioId) as Record<string, unknown> | undefined;
  if (!row) return null;

  const consulta_encerrada = isConsultaEncerrada({
    agendamento_id: row.agendamento_id as number | null,
    retificacao_de_id: row.retificacao_de_id as number | null,
    retificacao_finalizada: row.retificacao_finalizada as number | boolean | null,
  });

  let ficha;
  try {
    ficha = enriquecerProntuarioFicha({
      ...(row as Parameters<typeof enriquecerProntuarioFicha>[0]),
      consulta_encerrada,
    });
  } catch (e) {
    if (e instanceof FichaProntuarioError) return null;
    throw e;
  }

  const camposPdf = prepararCamposConsultaPdf(
    ficha.ficha_campos,
    ficha.dados,
    row.retorno_ate as string | null | undefined,
  );
  if (camposPdf.length === 0) return null;

  const ctxRow = getDocumentoContext(prontuarioId);
  if (!ctxRow) return null;

  return gerarPdfConsulta(
    ctxFromRow(ctxRow),
    ficha.ficha_titulo_documento,
    camposPdf,
  );
}

async function pdfReceita(prontuarioId: number): Promise<Buffer | null> {
  const row = getDocumentoContext(prontuarioId);
  if (!row) return null;
  const lista = loadReceitas(prontuarioId);
  if (!lista.length) return null;
  // Cada receita na sua folha (não junta os medicamentos de receitas diferentes).
  const pdfs: Buffer[] = [];
  for (const loaded of lista) {
    pdfs.push(
      await gerarPdfReceita(
        ctxFromRow(row),
        loaded.itens as {
          medicamento: string;
          dosagem?: string | null;
          via?: string | null;
          posologia?: string | null;
          quantidade?: string | null;
          duracao_dias?: number | null;
        }[],
        loaded.receita.observacoes,
      ),
    );
  }
  return pdfs.length === 1 ? pdfs[0] : mesclarPdfs(pdfs);
}

/**
 * Atestados/declarações do atendimento (todos, ou só `atestadoId`), cada um na sua folha.
 * O rodapé (local, data) sai com a data em que foi emitido — pode ser depois do atendimento.
 */
export async function pdfAtestados(prontuarioId: number, atestadoId?: number): Promise<Buffer | null> {
  const row = getDocumentoContext(prontuarioId);
  if (!row) return null;
  const lista = getDb()
    .prepare(
      `SELECT *, coalesce(emitido_em, data_emissao) AS quando FROM atestados
        WHERE prontuario_id = ? AND (? IS NULL OR id = ?) ORDER BY id`,
    )
    .all(prontuarioId, atestadoId ?? null, atestadoId ?? null) as (DadosAtestado & { quando: string })[];
  if (!lista.length) return null;
  const pdfs: Buffer[] = [];
  for (const a of lista) {
    pdfs.push(await gerarPdfAtestado({ ...ctxFromRow(row), data_emissao: a.quando }, a));
  }
  return pdfs.length === 1 ? pdfs[0] : mesclarPdfs(pdfs);
}

async function pdfAtestado(prontuarioId: number): Promise<Buffer | null> {
  return pdfAtestados(prontuarioId);
}

async function pdfPedidoExame(prontuarioId: number): Promise<Buffer | null> {
  const row = getDocumentoContext(prontuarioId);
  if (!row) return null;
  // Todos os pedidos do atendimento ("Novo pedido"), cada um nas suas folhas.
  const pedidos = getDb()
    .prepare(`SELECT * FROM pedidos_exame WHERE prontuario_id = ? ORDER BY id`)
    .all(prontuarioId) as {
    exames_solicitados: string;
    observacoes: string | null;
    observacoes_imagem: string | null;
    cid_codigo: string | null;
    cid_descricao: string | null;
  }[];
  const correcoes = carregarCorrecoesExame();
  const pdfs: Buffer[] = [];
  for (const pedido of pedidos) {
    if (!pedido.exames_solicitados?.trim()) continue;
    pdfs.push(
      await gerarPdfPedidoExame(
        ctxFromRow(row),
        pedido.exames_solicitados,
        pedido.observacoes,
        { codigo: pedido.cid_codigo, descricao: pedido.cid_descricao },
        correcoes,
        pedido.observacoes_imagem,
      ),
    );
  }
  if (!pdfs.length) return null;
  return pdfs.length === 1 ? pdfs[0] : mesclarPdfs(pdfs);
}

async function temConsultaPdf(prontuarioId: number): Promise<boolean> {
  const row = getDb()
    .prepare(
      `SELECT pr.agendamento_id, pr.retificacao_de_id, pr.retificacao_finalizada,
              pr.ficha_template_id, pr.template_snapshot_json, pr.dados_json,
              pr.queixa_principal, pr.anamnese, pr.exame_fisico, pr.hipotese_diagnostica,
              pr.cid_codigo, pr.cid_descricao, pr.conduta, pr.plano,
              pr.retorno_dias, pr.retorno_ate
       FROM prontuarios pr WHERE pr.id = ?`,
    )
    .get(prontuarioId) as Record<string, unknown> | undefined;
  if (!row) return false;

  const consulta_encerrada = isConsultaEncerrada({
    agendamento_id: row.agendamento_id as number | null,
    retificacao_de_id: row.retificacao_de_id as number | null,
    retificacao_finalizada: row.retificacao_finalizada as number | boolean | null,
  });

  try {
    const ficha = enriquecerProntuarioFicha({
      ...(row as Parameters<typeof enriquecerProntuarioFicha>[0]),
      consulta_encerrada,
    });
    return (
      prepararCamposConsultaPdf(
        ficha.ficha_campos,
        ficha.dados,
        row.retorno_ate as string | null | undefined,
      ).length > 0
    );
  } catch (e) {
    if (e instanceof FichaProntuarioError) return false;
    throw e;
  }
}

function temReceitaPdf(prontuarioId: number): boolean {
  return loadReceitas(prontuarioId).length > 0;
}

/** Todos os relatórios do atendimento, cada um na sua folha. */
async function pdfRelatorio(prontuarioId: number): Promise<Buffer | null> {
  const row = getDocumentoContext(prontuarioId);
  if (!row) return null;
  const lista = getDb()
    .prepare(
      `SELECT titulo, texto_html, cid_codigo, cid_descricao FROM relatorios
        WHERE prontuario_id = ? AND trim(texto_html) <> '' ORDER BY id`,
    )
    .all(prontuarioId) as {
    titulo: string;
    texto_html: string;
    cid_codigo: string | null;
    cid_descricao: string | null;
  }[];
  if (!lista.length) return null;
  const pdfs: Buffer[] = [];
  for (const r of lista) pdfs.push(await gerarPdfRelatorio(ctxFromRow(row), r));
  return pdfs.length === 1 ? pdfs[0] : mesclarPdfs(pdfs);
}

function temRelatorioPdf(prontuarioId: number): boolean {
  return Boolean(
    getDb()
      .prepare(`SELECT 1 FROM relatorios WHERE prontuario_id = ? AND trim(texto_html) <> '' LIMIT 1`)
      .get(prontuarioId),
  );
}

function temAtestadoPdf(prontuarioId: number): boolean {
  return Boolean(
    getDb()
      .prepare(`SELECT 1 FROM atestados WHERE prontuario_id = ? LIMIT 1`)
      .get(prontuarioId),
  );
}

function temPedidoPdf(prontuarioId: number): boolean {
  return Boolean(
    getDb()
      .prepare(
        `SELECT 1 FROM pedidos_exame WHERE prontuario_id = ? AND trim(exames_solicitados) <> '' LIMIT 1`,
      )
      .get(prontuarioId),
  );
}

export async function listarDocumentosLote(
  prontuarioId: number,
  req: Request,
): Promise<{ tipo: DocumentoLoteTipo; label: string }[]> {
  const ordem: DocumentoLoteTipo[] = [
    "consulta",
    "receita",
    "atestado",
    "pedido_exame",
    "relatorio",
  ];
  const out: { tipo: DocumentoLoteTipo; label: string }[] = [];

  for (const tipo of ordem) {
    if (tipo === "consulta" && !pode(req, "prontuario_ler", "prontuario_escrever")) {
      continue;
    }
    if (tipo === "receita" && !pode(req, "receituario", "prontuario_ler")) continue;
    if (
      (tipo === "atestado" || tipo === "pedido_exame" || tipo === "relatorio") &&
      !pode(req, "documentos", "prontuario_ler")
    ) {
      continue;
    }

    const ok =
      tipo === "consulta"
        ? await temConsultaPdf(prontuarioId)
        : tipo === "receita"
          ? temReceitaPdf(prontuarioId)
          : tipo === "atestado"
            ? temAtestadoPdf(prontuarioId)
            : tipo === "relatorio"
              ? temRelatorioPdf(prontuarioId)
              : temPedidoPdf(prontuarioId);

    if (ok) {
      out.push({ tipo, label: LABEL[tipo] });
    }
  }

  return out;
}

export async function mesclarPdfs(buffers: Buffer[]): Promise<Buffer> {
  const merged = await PDFDocument.create();
  for (const buf of buffers) {
    const doc = await PDFDocument.load(buf);
    const indices = doc.getPageIndices();
    const pages = await merged.copyPages(doc, indices);
    for (const page of pages) {
      merged.addPage(page);
    }
  }
  return Buffer.from(await merged.save());
}

export async function gerarDocumentosLotePdf(
  prontuarioId: number,
  req: Request,
): Promise<{ pdf: Buffer; incluidos: DocumentoLoteTipo[] }> {
  const disponiveis = await listarDocumentosLote(prontuarioId, req);
  if (!disponiveis.length) {
    throw new Error("Nenhum documento disponível para impressão em lote");
  }

  const buffers: Buffer[] = [];
  const incluidos: DocumentoLoteTipo[] = [];

  for (const { tipo } of disponiveis) {
    let buf: Buffer | null = null;
    if (tipo === "consulta") buf = await pdfConsulta(prontuarioId);
    if (tipo === "receita") buf = await pdfReceita(prontuarioId);
    if (tipo === "atestado") buf = await pdfAtestado(prontuarioId);
    if (tipo === "pedido_exame") buf = await pdfPedidoExame(prontuarioId);
    if (tipo === "relatorio") buf = await pdfRelatorio(prontuarioId);
    if (buf) {
      buffers.push(buf);
      incluidos.push(tipo);
    }
  }

  if (!buffers.length) {
    throw new Error("Nenhum documento disponível para impressão em lote");
  }

  const pdf = await mesclarPdfs(buffers);
  return { pdf, incluidos };
}
