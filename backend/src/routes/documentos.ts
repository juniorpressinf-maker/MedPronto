import { Router } from "express";
import { z } from "zod";
import { requireAuth, requireModulo } from "../auth/middleware.js";
import { getDb } from "../db/index.js";
import { asyncHandler } from "../middleware/asyncHandler.js";
import {
  gerarPdfAtestado,
  gerarPdfRelatorio,
  gerarPdfConsulta,
  gerarPdfPedidoExame,
  gerarPdfReceita,
} from "../services/documentPdf.js";
import {
  enriquecerProntuarioFicha,
  FichaProntuarioError,
  prepararCamposConsultaPdf,
} from "../services/fichaProntuario.js";
import {
  getDocumentoContext,
  getProntuarioOrThrow,
} from "../services/prontuarioAccess.js";
import {
  assertConsultaEditavel,
  isConsultaEncerrada,
  loadFlagsProntuario,
} from "../services/consultaEncerrada.js";
import { logAcesso } from "../services/logAcesso.js";
import {
  buscarCatalogo,
  memoriaPrescricao,
  variacoesOcultas,
  ocultarVariacaoPrescricao,
  registrarUsoDocumentos,
} from "../services/catalogoNomes.js";
import { carregarCorrecoesExame, salvarCorrecaoExame } from "../services/exameCategoria.js";
import { mesclarPdfs, pdfAtestados } from "../services/documentosLote.js";
import { limparHtmlProntuario } from "../services/textoFormatado.js";
import {
  gerarDocumentosLotePdf,
  listarDocumentosLote,
} from "../services/documentosLote.js";

export const documentosRouter = Router({ mergeParams: true });

documentosRouter.use(requireAuth());

const receitaItemSchema = z.object({
  medicamento: z.string().min(1).max(200),
  dosagem: z.string().max(100).optional().nullable(),
  via: z.string().max(50).optional().nullable(),
  posologia: z.string().max(300).optional().nullable(),
  quantidade: z.string().max(50).optional().nullable(),
  duracao_dias: z.number().int().min(1).max(999).nullable().optional(),
});

const receitaBodySchema = z.object({
  observacoes: z.string().max(2000).optional().nullable(),
  itens: z.array(receitaItemSchema).max(30),
  /** Receita que está sendo editada (o atendimento pode ter várias). */
  receita_id: z.number().int().positive().optional().nullable(),
  /** true: grava como receita nova (botão "Nova receita"). */
  nova: z.boolean().optional(),
});

const atestadoBodySchema = z.object({
  dias_afastamento: z.number().int().min(0).max(365).nullable().optional(),
  cid_codigo: z.string().max(10).optional().nullable(),
  cid_descricao: z.string().max(500).optional().nullable(),
  texto_livre: z.string().max(4000).optional().nullable(),
});

const pedidoBodySchema = z.object({
  exames_solicitados: z.string().min(1).max(8000),
  observacoes: z.string().max(2000).optional().nullable(),
  /** Indicação só da folha de imagem (vazia: usa `observacoes`). */
  observacoes_imagem: z.string().max(2000).optional().nullable(),
  cid_codigo: z.string().max(10).optional().nullable(),
  cid_descricao: z.string().max(500).optional().nullable(),
  /** Pedido que está sendo editado (o atendimento pode ter vários). */
  pedido_id: z.number().int().positive().optional().nullable(),
  /** true: grava como pedido novo (botão "Novo pedido"). */
  novo: z.boolean().optional(),
});

/**
 * Um atendimento pode ter vários pedidos ("Novo pedido" depois de imprimir):
 * cada um sai sozinho, sem repetir os exames dos anteriores.
 */
function listarPedidos(prontuarioId: number) {
  return (
    getDb()
      .prepare(
        `SELECT id, data_emissao, exames_solicitados FROM pedidos_exame
          WHERE prontuario_id = ? ORDER BY id`,
      )
      .all(prontuarioId) as { id: number; data_emissao: string; exames_solicitados: string }[]
  ).map((p) => {
    const exames = p.exames_solicitados.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    return {
      id: p.id,
      data_emissao: p.data_emissao,
      total_exames: exames.length,
      resumo: exames.slice(0, 3).join(", "),
    };
  });
}

/** Sem `pedidoId`: o mais recente. Com `pedidoId` de outro atendimento: 404. */
function loadPedido(prontuarioId: number, pedidoId?: number) {
  const pedido = pedidoId
    ? getDb().prepare(`SELECT * FROM pedidos_exame WHERE id = ? AND prontuario_id = ?`).get(pedidoId, prontuarioId)
    : getDb()
        .prepare(`SELECT * FROM pedidos_exame WHERE prontuario_id = ? ORDER BY id DESC LIMIT 1`)
        .get(prontuarioId);
  if (pedidoId && !pedido) {
    throw Object.assign(new Error("Pedido não encontrado neste atendimento"), { status: 404 });
  }
  return { pedido: pedido ?? null, pedidos: listarPedidos(prontuarioId) };
}

const pedidoIdQuery = z.object({ pedido_id: z.coerce.number().int().positive().optional() });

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

/**
 * Um atendimento pode ter várias receitas ("Nova receita" depois de imprimir):
 * cada uma sai sozinha, sem repetir os medicamentos das anteriores.
 */
function listarReceitas(prontuarioId: number) {
  return getDb()
    .prepare(
      `SELECT r.id, r.data_emissao,
              (SELECT COUNT(*) FROM receita_itens ri WHERE ri.receita_id = r.id) AS total_itens,
              (SELECT group_concat(medicamento, ', ') FROM
                 (SELECT medicamento FROM receita_itens ri WHERE ri.receita_id = r.id ORDER BY ri.id LIMIT 3)
              ) AS resumo
         FROM receitas r
        WHERE r.prontuario_id = ?
        ORDER BY r.id`,
    )
    .all(prontuarioId) as { id: number; data_emissao: string; total_itens: number; resumo: string | null }[];
}

/** Sem `receitaId`: a mais recente. Com `receitaId` de outro atendimento: 404. */
function loadReceita(prontuarioId: number, receitaId?: number) {
  const receita = (
    receitaId
      ? getDb()
          .prepare(`SELECT * FROM receitas WHERE id = ? AND prontuario_id = ?`)
          .get(receitaId, prontuarioId)
      : getDb()
          .prepare(`SELECT * FROM receitas WHERE prontuario_id = ? ORDER BY id DESC LIMIT 1`)
          .get(prontuarioId)
  ) as { id: number; observacoes: string | null } | undefined;
  if (receitaId && !receita) {
    throw Object.assign(new Error("Receita não encontrada neste atendimento"), { status: 404 });
  }
  const receitas = listarReceitas(prontuarioId);
  if (!receita) return { receita: null, itens: [], receitas };
  const itens = getDb()
    .prepare(`SELECT * FROM receita_itens WHERE receita_id = ? ORDER BY id`)
    .all(receita.id);
  return { receita, itens, receitas };
}

const receitaIdQuery = z.object({ receita_id: z.coerce.number().int().positive().optional() });

documentosRouter.get(
  "/receita",
  requireModulo("receituario", "prontuario_ler"),
  asyncHandler(async (req, res) => {
    const prontuarioId = Number(req.params.prontuarioId);
    getProntuarioOrThrow(prontuarioId, req, "ler");
    const { receita_id } = receitaIdQuery.parse(req.query);
    res.json(loadReceita(prontuarioId, receita_id));
  }),
);

documentosRouter.put(
  "/receita",
  requireModulo("receituario"),
  asyncHandler(async (req, res) => {
    const prontuarioId = Number(req.params.prontuarioId);
    const pr = getProntuarioOrThrow(prontuarioId, req);
    assertConsultaEditavel(prontuarioId);
    const body = receitaBodySchema.parse(req.body);
    const db = getDb();
    // receita_id: grava nela. nova: cria outra receita. Nenhum: a mais recente (compatível).
    const existing = body.nova
      ? undefined
      : body.receita_id
        ? (db
            .prepare(`SELECT id FROM receitas WHERE id = ? AND prontuario_id = ?`)
            .get(body.receita_id, prontuarioId) as { id: number } | undefined)
        : (db
            .prepare(`SELECT id FROM receitas WHERE prontuario_id = ? ORDER BY id DESC LIMIT 1`)
            .get(prontuarioId) as { id: number } | undefined);
    if (body.receita_id && !body.nova && !existing) {
      res.status(404).json({ error: "Receita não encontrada neste atendimento" });
      return;
    }

    const tx = db.transaction(() => {
      let receitaId: number;
      if (existing) {
        receitaId = existing.id;
        db.prepare(`UPDATE receitas SET observacoes = ? WHERE id = ?`).run(
          body.observacoes ?? null,
          receitaId,
        );
        db.prepare(`DELETE FROM receita_itens WHERE receita_id = ?`).run(receitaId);
      } else {
        const info = db
          .prepare(
            `INSERT INTO receitas (prontuario_id, paciente_id, medico_id, observacoes)
             VALUES (?, ?, ?, ?)`,
          )
          .run(prontuarioId, pr.paciente_id, pr.medico_id, body.observacoes ?? null);
        receitaId = Number(info.lastInsertRowid);
      }
      const ins = db.prepare(
        `INSERT INTO receita_itens (receita_id, medicamento, dosagem, via, posologia, quantidade, duracao_dias)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const it of body.itens) {
        ins.run(
          receitaId,
          it.medicamento,
          it.dosagem ?? null,
          it.via ?? null,
          it.posologia ?? null,
          it.quantidade ?? null,
          it.duracao_dias ?? null,
        );
      }
      return receitaId;
    });
    const salvaId = tx();
    res.json(loadReceita(prontuarioId, salvaId));
  }),
);

// ------------------------------------------------ busca automática + memória de prescrição

const sugestoesQuery = z.object({ q: z.string().max(200).optional().default("") });

/** Sugestões de medicamento — prioriza o que o médico do prontuário mais receita. */
documentosRouter.get(
  "/receita/sugestoes",
  requireModulo("receituario"),
  asyncHandler(async (req, res) => {
    const pr = getProntuarioOrThrow(Number(req.params.prontuarioId), req, "ler");
    const { q } = sugestoesQuery.parse(req.query);
    res.json({ itens: buscarCatalogo("medicamento", q, pr.medico_id) });
  }),
);

/** Como o médico do prontuário costuma prescrever o medicamento (até 3 variações). */
documentosRouter.get(
  "/receita/memoria",
  requireModulo("receituario"),
  asyncHandler(async (req, res) => {
    const prontuarioId = Number(req.params.prontuarioId);
    const pr = getProntuarioOrThrow(prontuarioId, req, "ler");
    const { nome } = z.object({ nome: z.string().max(200) }).parse(req.query);
    res.json({
      variacoes: memoriaPrescricao(pr.medico_id, nome),
      ocultas: variacoesOcultas(pr.medico_id, nome),
    });
  }),
);

/** Não sugerir mais uma variação (ex.: digitada errada). Só vale para o médico do prontuário. */
documentosRouter.post(
  "/receita/memoria/ocultar",
  requireModulo("receituario"),
  asyncHandler(async (req, res) => {
    const pr = getProntuarioOrThrow(Number(req.params.prontuarioId), req);
    const body = z
      .object({ nome: z.string().min(1).max(200), assinatura: z.string().max(1000) })
      .parse(req.body);
    ocultarVariacaoPrescricao(pr.medico_id, body.nome, body.assinatura);
    res.json({ ok: true });
  }),
);

/** Categoria (laboratório / imagem) que o médico corrigiu por exame: o pedido sai em folhas. */
documentosRouter.get(
  "/pedido-exame/categorias",
  requireModulo("documentos", "prontuario_ler"),
  asyncHandler(async (req, res) => {
    getProntuarioOrThrow(Number(req.params.prontuarioId), req, "ler");
    res.json({ correcoes: carregarCorrecoesExame() });
  }),
);

documentosRouter.put(
  "/pedido-exame/categorias",
  requireModulo("documentos"),
  asyncHandler(async (req, res) => {
    getProntuarioOrThrow(Number(req.params.prontuarioId), req);
    const body = z
      .object({ nome: z.string().min(1).max(300), categoria: z.enum(["lab", "imagem"]) })
      .parse(req.body);
    salvarCorrecaoExame(body.nome, body.categoria, req.usuario?.id ?? null);
    res.json({ correcoes: carregarCorrecoesExame() });
  }),
);

documentosRouter.get(
  "/pedido-exame/sugestoes",
  requireModulo("documentos"),
  asyncHandler(async (req, res) => {
    const pr = getProntuarioOrThrow(Number(req.params.prontuarioId), req, "ler");
    const { q } = sugestoesQuery.parse(req.query);
    res.json({ itens: buscarCatalogo("exame", q, pr.medico_id) });
  }),
);

documentosRouter.get(
  "/receita/pdf",
  requireModulo("receituario", "prontuario_ler"),
  asyncHandler(async (req, res) => {
    const prontuarioId = Number(req.params.prontuarioId);
    getProntuarioOrThrow(prontuarioId, req, "ler");
    registrarUsoDocumentos(prontuarioId); // emitido: entra nas sugestões
    const row = getDocumentoContext(prontuarioId);
    if (!row) {
      res.status(404).json({ error: "Prontuário não encontrado" });
      return;
    }
    const { receita_id } = receitaIdQuery.parse(req.query);
    // Com receita_id: só ela (tela da receita). Sem: todas do atendimento, cada uma na sua folha (histórico).
    const ids = receita_id ? [receita_id] : listarReceitas(prontuarioId).map((r) => r.id);
    const pdfs: Buffer[] = [];
    for (const id of ids) {
      const { receita, itens } = loadReceita(prontuarioId, id);
      if (!receita || itens.length === 0) continue;
      pdfs.push(
        await gerarPdfReceita(
          ctxFromRow(row),
          itens as {
            medicamento: string;
            dosagem?: string | null;
            via?: string | null;
            posologia?: string | null;
            quantidade?: string | null;
            duracao_dias?: number | null;
          }[],
          receita.observacoes,
        ),
      );
    }
    if (!pdfs.length) {
      res.status(400).json({ error: "Salve a receita com ao menos um medicamento" });
      return;
    }
    const pdf = pdfs.length === 1 ? pdfs[0] : await mesclarPdfs(pdfs);
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader(
      "Content-Disposition",
      `inline; filename="receita-${prontuarioId}.pdf"`,
    );
    res.send(pdf);
  }),
);

documentosRouter.get(
  "/atestado",
  requireModulo("documentos", "prontuario_ler"),
  asyncHandler(async (req, res) => {
    const prontuarioId = Number(req.params.prontuarioId);
    getProntuarioOrThrow(prontuarioId, req, "ler");
    const atestado = getDb()
      .prepare(`SELECT * FROM atestados WHERE prontuario_id = ? ORDER BY id DESC LIMIT 1`)
      .get(prontuarioId);
    res.json({ atestado: atestado ?? null });
  }),
);

documentosRouter.put(
  "/atestado",
  requireModulo("documentos"),
  asyncHandler(async (req, res) => {
    const prontuarioId = Number(req.params.prontuarioId);
    const pr = getProntuarioOrThrow(prontuarioId, req);
    assertConsultaEditavel(prontuarioId);
    const body = atestadoBodySchema.parse(req.body);
    const db = getDb();
    const existing = db
      .prepare(`SELECT id FROM atestados WHERE prontuario_id = ? ORDER BY id DESC LIMIT 1`)
      .get(prontuarioId) as { id: number } | undefined;

    if (existing) {
      db.prepare(
        `UPDATE atestados SET dias_afastamento = ?, cid_codigo = ?, cid_descricao = ?, texto_livre = ?
         WHERE id = ?`,
      ).run(
        body.dias_afastamento ?? null,
        body.cid_codigo ?? null,
        body.cid_descricao ?? null,
        body.texto_livre ?? null,
        existing.id,
      );
    } else {
      db.prepare(
        `INSERT INTO atestados (prontuario_id, paciente_id, medico_id, dias_afastamento, cid_codigo, cid_descricao, texto_livre)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        prontuarioId,
        pr.paciente_id,
        pr.medico_id,
        body.dias_afastamento ?? null,
        body.cid_codigo ?? null,
        body.cid_descricao ?? null,
        body.texto_livre ?? null,
      );
    }
    const atestado = db
      .prepare(`SELECT * FROM atestados WHERE prontuario_id = ? ORDER BY id DESC LIMIT 1`)
      .get(prontuarioId);
    res.json({ atestado });
  }),
);

documentosRouter.get(
  "/atestado/pdf",
  requireModulo("documentos", "prontuario_ler"),
  asyncHandler(async (req, res) => {
    const prontuarioId = Number(req.params.prontuarioId);
    getProntuarioOrThrow(prontuarioId, req, "ler");
    const q = z.object({ atestado_id: z.coerce.number().int().positive().optional() }).parse(req.query);
    // Com atestado_id: só ele. Sem: todos do atendimento, cada um na sua folha (histórico).
    const pdf = await pdfAtestados(prontuarioId, q.atestado_id);
    if (!pdf) {
      res.status(400).json({ error: "Nenhum atestado para imprimir" });
      return;
    }
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `inline; filename="atestado-${prontuarioId}.pdf"`);
    res.send(pdf);
  }),
);

documentosRouter.get(
  "/pedido-exame",
  requireModulo("documentos", "prontuario_ler"),
  asyncHandler(async (req, res) => {
    const prontuarioId = Number(req.params.prontuarioId);
    getProntuarioOrThrow(prontuarioId, req, "ler");
    const { pedido_id } = pedidoIdQuery.parse(req.query);
    res.json(loadPedido(prontuarioId, pedido_id));
  }),
);

documentosRouter.put(
  "/pedido-exame",
  requireModulo("documentos"),
  asyncHandler(async (req, res) => {
    const prontuarioId = Number(req.params.prontuarioId);
    const pr = getProntuarioOrThrow(prontuarioId, req);
    assertConsultaEditavel(prontuarioId);
    const body = pedidoBodySchema.parse(req.body);
    const db = getDb();
    // pedido_id: grava nele. novo: cria outro pedido. Nenhum: o mais recente (compatível).
    const existing = body.novo
      ? undefined
      : body.pedido_id
        ? (db
            .prepare(`SELECT id FROM pedidos_exame WHERE id = ? AND prontuario_id = ?`)
            .get(body.pedido_id, prontuarioId) as { id: number } | undefined)
        : (db
            .prepare(`SELECT id FROM pedidos_exame WHERE prontuario_id = ? ORDER BY id DESC LIMIT 1`)
            .get(prontuarioId) as { id: number } | undefined);
    if (body.pedido_id && !body.novo && !existing) {
      res.status(404).json({ error: "Pedido não encontrado neste atendimento" });
      return;
    }

    const salvoId = db.transaction((): number => {
      if (existing) {
        db.prepare(
          `UPDATE pedidos_exame SET exames_solicitados = ?, observacoes = ?, observacoes_imagem = ?,
           cid_codigo = ?, cid_descricao = ? WHERE id = ?`,
        ).run(
          body.exames_solicitados,
          body.observacoes ?? null,
          body.observacoes_imagem?.trim() || null,
          body.cid_codigo?.trim() || null,
          body.cid_descricao?.trim() || null,
          existing.id,
        );
        return existing.id;
      } else {
        const info = db.prepare(
          `INSERT INTO pedidos_exame (prontuario_id, paciente_id, medico_id, exames_solicitados, observacoes,
           observacoes_imagem, cid_codigo, cid_descricao)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          prontuarioId,
          pr.paciente_id,
          pr.medico_id,
          body.exames_solicitados,
          body.observacoes ?? null,
          body.observacoes_imagem?.trim() || null,
          body.cid_codigo?.trim() || null,
          body.cid_descricao?.trim() || null,
        );
        return Number(info.lastInsertRowid);
      }
    })();
    res.json(loadPedido(prontuarioId, salvoId));
  }),
);

documentosRouter.get(
  "/pedido-exame/pdf",
  requireModulo("documentos", "prontuario_ler"),
  asyncHandler(async (req, res) => {
    const prontuarioId = Number(req.params.prontuarioId);
    getProntuarioOrThrow(prontuarioId, req, "ler");
    registrarUsoDocumentos(prontuarioId); // emitido: entra nas sugestões
    const row = getDocumentoContext(prontuarioId);
    if (!row) {
      res.status(404).json({ error: "Prontuário não encontrado" });
      return;
    }
    const { pedido_id } = pedidoIdQuery.parse(req.query);
    // Com pedido_id: só ele (tela do pedido). Sem: todos do atendimento, cada um nas suas folhas (histórico).
    const ids = pedido_id ? [pedido_id] : listarPedidos(prontuarioId).map((p) => p.id);
    const correcoes = carregarCorrecoesExame();
    const pdfs: Buffer[] = [];
    for (const id of ids) {
      const pedido = loadPedido(prontuarioId, id).pedido as
        | {
          exames_solicitados: string;
          observacoes: string | null;
          observacoes_imagem: string | null;
          cid_codigo: string | null;
          cid_descricao: string | null;
        }
        | null;
      if (!pedido?.exames_solicitados?.trim()) continue;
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
    if (!pdfs.length) {
      res.status(400).json({ error: "Salve o pedido de exame antes de gerar o PDF" });
      return;
    }
    const pdf = pdfs.length === 1 ? pdfs[0] : await mesclarPdfs(pdfs);
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader(
      "Content-Disposition",
      `inline; filename="pedido-exame-${prontuarioId}.pdf"`,
    );
    res.send(pdf);
  }),
);

documentosRouter.get(
  "/lote",
  requireModulo(
    "prontuario_ler",
    "prontuario_escrever",
    "receituario",
    "documentos",
  ),
  asyncHandler(async (req, res) => {
    const prontuarioId = Number(req.params.prontuarioId);
    getProntuarioOrThrow(prontuarioId, req, "ler");
    const documentos = await listarDocumentosLote(prontuarioId, req);
    res.json({ documentos });
  }),
);

documentosRouter.get(
  "/lote/pdf",
  requireModulo(
    "prontuario_ler",
    "prontuario_escrever",
    "receituario",
    "documentos",
  ),
  asyncHandler(async (req, res) => {
    const prontuarioId = Number(req.params.prontuarioId);
    const pr = getProntuarioOrThrow(prontuarioId, req, "ler");
    registrarUsoDocumentos(prontuarioId); // emitido: entra nas sugestões
    try {
      const { pdf, incluidos } = await gerarDocumentosLotePdf(prontuarioId, req);
      logAcesso({
        usuarioId: req.usuario!.id,
        pacienteId: pr.paciente_id,
        acao: "documentos_lote_pdf",
        detalhe: `prontuario=${prontuarioId} docs=${incluidos.join(",")}`,
      });
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader(
        "Content-Disposition",
        `inline; filename="consulta-${prontuarioId}-documentos.pdf"`,
      );
      res.send(pdf);
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : "Erro ao gerar PDF em lote";
      res.status(400).json({ error: msg });
    }
  }),
);

documentosRouter.get(
  "/consulta/pdf",
  requireModulo("prontuario_ler", "prontuario_escrever"),
  asyncHandler(async (req, res) => {
    const prontuarioId = Number(req.params.prontuarioId);
    getProntuarioOrThrow(prontuarioId, req, "ler");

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

    if (!row) {
      res.status(404).json({ error: "Prontuário não encontrado" });
      return;
    }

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
      if (e instanceof FichaProntuarioError) {
        res.status(e.status).json({ error: e.message });
        return;
      }
      throw e;
    }

    const camposPdf = prepararCamposConsultaPdf(
      ficha.ficha_campos,
      ficha.dados,
      row.retorno_ate as string | null | undefined,
    );

    if (camposPdf.length === 0) {
      res.status(400).json({ error: "Nenhum dado clínico para imprimir" });
      return;
    }

    const ctxRow = getDocumentoContext(prontuarioId);
    if (!ctxRow) {
      res.status(404).json({ error: "Prontuário não encontrado" });
      return;
    }

    const pdf = await gerarPdfConsulta(
      ctxFromRow(ctxRow),
      ficha.ficha_titulo_documento,
      camposPdf,
    );
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader(
      "Content-Disposition",
      `inline; filename="consulta-${prontuarioId}.pdf"`,
    );
    res.send(pdf);
  }),
);

// ---------------------------------------------------------------------------
// Relatório / laudo do atendimento (vários por atendimento, cada um sai sozinho)
// ---------------------------------------------------------------------------

const relatorioBodySchema = z.object({
  titulo: z.string().max(120).optional().nullable(),
  texto_html: z.string().max(200_000),
  cid_codigo: z.string().max(20).optional().nullable(),
  cid_descricao: z.string().max(500).optional().nullable(),
  /** Relatório que está sendo editado. */
  relatorio_id: z.number().int().positive().optional().nullable(),
  /** true: grava como relatório novo (botão "Novo relatório"). */
  novo: z.boolean().optional(),
});

const relatorioIdQuery = z.object({ relatorio_id: z.coerce.number().int().positive().optional() });

function listarRelatorios(prontuarioId: number) {
  return getDb()
    .prepare(
      `SELECT id, titulo, data_emissao FROM relatorios WHERE prontuario_id = ? ORDER BY id`,
    )
    .all(prontuarioId) as { id: number; titulo: string; data_emissao: string }[];
}

/** Sem `relatorioId`: o mais recente. Com `relatorioId` de outro atendimento: 404. */
function loadRelatorio(prontuarioId: number, relatorioId?: number) {
  const relatorio = relatorioId
    ? getDb().prepare(`SELECT * FROM relatorios WHERE id = ? AND prontuario_id = ?`).get(relatorioId, prontuarioId)
    : getDb()
        .prepare(`SELECT * FROM relatorios WHERE prontuario_id = ? ORDER BY id DESC LIMIT 1`)
        .get(prontuarioId);
  if (relatorioId && !relatorio) {
    throw Object.assign(new Error("Relatório não encontrado neste atendimento"), { status: 404 });
  }
  return { relatorio: relatorio ?? null, relatorios: listarRelatorios(prontuarioId) };
}

documentosRouter.get(
  "/relatorio",
  requireModulo("documentos", "prontuario_ler"),
  asyncHandler(async (req, res) => {
    const prontuarioId = Number(req.params.prontuarioId);
    getProntuarioOrThrow(prontuarioId, req, "ler");
    const { relatorio_id } = relatorioIdQuery.parse(req.query);
    res.json(loadRelatorio(prontuarioId, relatorio_id));
  }),
);

documentosRouter.put(
  "/relatorio",
  requireModulo("documentos"),
  asyncHandler(async (req, res) => {
    const prontuarioId = Number(req.params.prontuarioId);
    const pr = getProntuarioOrThrow(prontuarioId, req);
    assertConsultaEditavel(prontuarioId);
    const body = relatorioBodySchema.parse(req.body);
    const db = getDb();
    const existing = body.novo
      ? undefined
      : body.relatorio_id
        ? (db
            .prepare(`SELECT id FROM relatorios WHERE id = ? AND prontuario_id = ?`)
            .get(body.relatorio_id, prontuarioId) as { id: number } | undefined)
        : (db
            .prepare(`SELECT id FROM relatorios WHERE prontuario_id = ? ORDER BY id DESC LIMIT 1`)
            .get(prontuarioId) as { id: number } | undefined);
    if (body.relatorio_id && !body.novo && !existing) {
      res.status(404).json({ error: "Relatório não encontrado neste atendimento" });
      return;
    }
    const titulo = body.titulo?.trim() || "RELATÓRIO MÉDICO";
    const html = limparHtmlProntuario(body.texto_html);
    const cidCodigo = body.cid_codigo?.trim() || null;
    const cidDescricao = body.cid_descricao?.trim() || null;
    let salvoId: number;
    if (existing) {
      db.prepare(
        `UPDATE relatorios SET titulo = ?, texto_html = ?, cid_codigo = ?, cid_descricao = ?,
                atualizado_em = datetime('now', 'localtime')
          WHERE id = ?`,
      ).run(titulo, html, cidCodigo, cidDescricao, existing.id);
      salvoId = existing.id;
    } else {
      const info = db
        .prepare(
          `INSERT INTO relatorios (prontuario_id, paciente_id, medico_id, titulo, texto_html, cid_codigo, cid_descricao)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(prontuarioId, pr.paciente_id, pr.medico_id, titulo, html, cidCodigo, cidDescricao);
      salvoId = Number(info.lastInsertRowid);
    }
    res.json(loadRelatorio(prontuarioId, salvoId));
  }),
);

documentosRouter.get(
  "/relatorio/pdf",
  requireModulo("documentos", "prontuario_ler"),
  asyncHandler(async (req, res) => {
    const prontuarioId = Number(req.params.prontuarioId);
    getProntuarioOrThrow(prontuarioId, req, "ler");
    const row = getDocumentoContext(prontuarioId);
    if (!row) {
      res.status(404).json({ error: "Prontuário não encontrado" });
      return;
    }
    const { relatorio_id } = relatorioIdQuery.parse(req.query);
    // Com relatorio_id: só ele (tela do relatório). Sem: todos do atendimento (histórico).
    const ids = relatorio_id ? [relatorio_id] : listarRelatorios(prontuarioId).map((r) => r.id);
    const pdfs: Buffer[] = [];
    for (const id of ids) {
      const r = loadRelatorio(prontuarioId, id).relatorio as
        | { titulo: string; texto_html: string; cid_codigo: string | null; cid_descricao: string | null }
        | null;
      if (!r?.texto_html?.trim()) continue;
      pdfs.push(await gerarPdfRelatorio(ctxFromRow(row), r));
    }
    if (!pdfs.length) {
      res.status(400).json({ error: "Escreva o relatório antes de imprimir" });
      return;
    }
    const pdf = pdfs.length === 1 ? pdfs[0] : await mesclarPdfs(pdfs);
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `inline; filename="relatorio-${prontuarioId}.pdf"`);
    res.send(pdf);
  }),
);

// Modelos de relatório (da clínica toda): "Aplicar modelo" / "Salvar como modelo".
documentosRouter.get(
  "/relatorio-modelos",
  requireModulo("documentos"),
  asyncHandler(async (req, res) => {
    getProntuarioOrThrow(Number(req.params.prontuarioId), req, "ler");
    const modelos = getDb()
      .prepare(`SELECT id, nome, titulo, texto_html FROM relatorio_modelos ORDER BY nome COLLATE NOCASE`)
      .all();
    res.json({ modelos });
  }),
);

const relatorioModeloSchema = z.object({
  nome: z.string().trim().min(2, "Dê um nome ao modelo").max(80),
  titulo: z.string().max(120).optional().nullable(),
  texto_html: z.string().max(200_000),
});

documentosRouter.post(
  "/relatorio-modelos",
  requireModulo("documentos"),
  asyncHandler(async (req, res) => {
    getProntuarioOrThrow(Number(req.params.prontuarioId), req, "ler");
    const body = relatorioModeloSchema.parse(req.body);
    const db = getDb();
    const titulo = body.titulo?.trim() || "RELATÓRIO MÉDICO";
    const html = limparHtmlProntuario(body.texto_html);
    // Mesmo nome: atualiza o modelo (o médico está "salvando por cima").
    const existe = db
      .prepare(`SELECT id FROM relatorio_modelos WHERE nome = ? COLLATE NOCASE`)
      .get(body.nome) as { id: number } | undefined;
    if (existe) {
      db.prepare(`UPDATE relatorio_modelos SET titulo = ?, texto_html = ? WHERE id = ?`).run(
        titulo,
        html,
        existe.id,
      );
    } else {
      db.prepare(
        `INSERT INTO relatorio_modelos (nome, titulo, texto_html, criado_por) VALUES (?, ?, ?, ?)`,
      ).run(body.nome, titulo, html, req.usuario!.id);
    }
    res.json({ ok: true, atualizado: Boolean(existe) });
  }),
);

documentosRouter.delete(
  "/relatorio-modelos/:modeloId",
  requireModulo("documentos"),
  asyncHandler(async (req, res) => {
    getProntuarioOrThrow(Number(req.params.prontuarioId), req, "ler");
    getDb().prepare(`DELETE FROM relatorio_modelos WHERE id = ?`).run(Number(req.params.modeloId));
    res.json({ ok: true });
  }),
);

// ---------------------------------------------------------------------------
// Atestado / Declaração (uma aba): por dias, por horário ou declaração de comparecimento;
// do paciente ou do acompanhante. Pode emitir depois (outro dia, consulta finalizada):
// o texto cita o dia do atendimento e o rodapé sai com a data de emissão (hoje).
// ---------------------------------------------------------------------------

function listarAtestados(prontuarioId: number) {
  return getDb()
    .prepare(
      `SELECT id, tipo, para, acompanhante_nome, acompanhante_documento, data_referencia, hora_inicio,
              hora_fim, dias_afastamento, cid_codigo, cid_descricao, texto_livre,
              coalesce(emitido_em, data_emissao) AS emitido_em, apos_finalizar
         FROM atestados WHERE prontuario_id = ? ORDER BY id`,
    )
    .all(prontuarioId);
}

function consultaFinalizada(prontuarioId: number): boolean {
  const f = loadFlagsProntuario(prontuarioId);
  return f ? isConsultaEncerrada(f) : true;
}

function hojeIso(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function horaAgora(): string {
  const d = new Date();
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/**
 * Sugestão para a tela: dia = dia do atendimento; início = hora marcada na agenda (ou a hora em que
 * o atendimento abriu); fim = agora se for hoje (senão, a hora do atendimento). O médico ajusta.
 */
function sugestaoAtestado(prontuarioId: number) {
  const row = getDb()
    .prepare(
      `SELECT pr.data_atendimento, a.data AS ag_data, a.hora AS ag_hora
         FROM prontuarios pr
         LEFT JOIN agendamentos a ON a.id = pr.agendamento_id
        WHERE pr.id = ?`,
    )
    .get(prontuarioId) as
    | { data_atendimento: string; ag_data: string | null; ag_hora: string | null }
    | undefined;
  const data = (row?.data_atendimento ?? "").slice(0, 10) || hojeIso();
  const horaAt = (row?.data_atendimento ?? "").slice(11, 16) || horaAgora();
  const inicio = row?.ag_hora && row.ag_data === data ? row.ag_hora.slice(0, 5) : horaAt;
  let fim = data === hojeIso() ? horaAgora() : horaAt;
  if (fim < inicio) fim = inicio;
  return { data, hora_inicio: inicio, hora_fim: fim };
}

documentosRouter.get(
  "/atestados",
  requireModulo("documentos", "prontuario_ler"),
  asyncHandler(async (req, res) => {
    const prontuarioId = Number(req.params.prontuarioId);
    getProntuarioOrThrow(prontuarioId, req, "ler");
    res.json({
      atestados: listarAtestados(prontuarioId),
      sugestao: sugestaoAtestado(prontuarioId),
      consulta_encerrada: consultaFinalizada(prontuarioId),
    });
  }),
);

const HORA = /^([01]\d|2[0-3]):[0-5]\d$/;

const atestadoNovoSchema = z
  .object({
    tipo: z.enum(["dias", "horario", "declaracao"]),
    para: z.enum(["paciente", "acompanhante"]),
    acompanhante_nome: z.string().max(150).optional().nullable(),
    acompanhante_documento: z.string().max(40).optional().nullable(),
    data_referencia: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Data inválida"),
    hora_inicio: z.string().regex(HORA, "Horário inicial inválido").optional().nullable(),
    hora_fim: z.string().regex(HORA, "Horário final inválido").optional().nullable(),
    dias_afastamento: z.number().int().min(1, "Informe os dias").max(365).optional().nullable(),
    cid_codigo: z.string().max(20).optional().nullable(),
    cid_descricao: z.string().max(500).optional().nullable(),
    texto_livre: z.string().max(4000).optional().nullable(),
  })
  .refine((d) => d.para === "paciente" || Boolean(d.acompanhante_nome?.trim()), {
    message: "Informe o nome do acompanhante",
  })
  .refine((d) => d.tipo !== "dias" || (d.dias_afastamento ?? 0) > 0, {
    message: "Informe quantos dias de afastamento",
  })
  .refine((d) => d.tipo === "dias" || (Boolean(d.hora_inicio) && Boolean(d.hora_fim)), {
    message: "Informe o horário (das … às …)",
  })
  .refine((d) => d.tipo === "dias" || String(d.hora_fim) >= String(d.hora_inicio), {
    message: "O horário final não pode ser antes do inicial",
  });

/** Valores normalizados (sem CID para declaração/acompanhante; sem horário no "por dias"...). */
function valoresAtestado(b: z.infer<typeof atestadoNovoSchema>) {
  const acomp = b.para === "acompanhante";
  const semCid = b.tipo === "declaracao" || acomp;
  return {
    tipo: b.tipo,
    para: b.para,
    acompanhante_nome: acomp ? b.acompanhante_nome!.trim().toUpperCase() : null,
    acompanhante_documento: acomp ? b.acompanhante_documento?.trim() || null : null,
    data_referencia: b.data_referencia,
    hora_inicio: b.tipo === "dias" ? null : (b.hora_inicio ?? null),
    hora_fim: b.tipo === "dias" ? null : (b.hora_fim ?? null),
    dias_afastamento: b.tipo === "dias" ? (b.dias_afastamento ?? null) : null,
    cid_codigo: semCid ? null : b.cid_codigo?.trim() || null,
    cid_descricao: semCid ? null : b.cid_descricao?.trim() || null,
    texto_livre: b.texto_livre?.trim() || null,
  };
}

/**
 * Pode mudar/excluir: com a consulta aberta; ou o que foi emitido DEPOIS de finalizar,
 * no mesmo dia, por quem emitiu (corrigir na hora um pedido feito depois).
 */
function assertAtestadoEditavel(prontuarioId: number, atestadoId: number, usuarioId: number) {
  const a = getDb()
    .prepare(
      `SELECT id, apos_finalizar, emitido_por, date(coalesce(emitido_em, data_emissao)) AS dia
         FROM atestados WHERE id = ? AND prontuario_id = ?`,
    )
    .get(atestadoId, prontuarioId) as
    | { id: number; apos_finalizar: number; emitido_por: number | null; dia: string }
    | undefined;
  if (!a) {
    throw Object.assign(new Error("Atestado não encontrado neste atendimento"), { status: 404 });
  }
  const corrigindoNaHora = a.apos_finalizar === 1 && a.emitido_por === usuarioId && a.dia === hojeIso();
  if (!corrigindoNaHora) assertConsultaEditavel(prontuarioId);
}

documentosRouter.put(
  "/atestados/:atestadoId",
  requireModulo("documentos"),
  asyncHandler(async (req, res) => {
    const prontuarioId = Number(req.params.prontuarioId);
    getProntuarioOrThrow(prontuarioId, req);
    const id = Number(req.params.atestadoId);
    assertAtestadoEditavel(prontuarioId, id, req.usuario!.id);
    const v = valoresAtestado(atestadoNovoSchema.parse(req.body));
    getDb()
      .prepare(
        `UPDATE atestados SET tipo = ?, para = ?, acompanhante_nome = ?, acompanhante_documento = ?,
                data_referencia = ?, hora_inicio = ?, hora_fim = ?, dias_afastamento = ?,
                cid_codigo = ?, cid_descricao = ?, texto_livre = ?
          WHERE id = ?`,
      )
      .run(
        v.tipo,
        v.para,
        v.acompanhante_nome,
        v.acompanhante_documento,
        v.data_referencia,
        v.hora_inicio,
        v.hora_fim,
        v.dias_afastamento,
        v.cid_codigo,
        v.cid_descricao,
        v.texto_livre,
        id,
      );
    res.json({ id, atestados: listarAtestados(prontuarioId) });
  }),
);

documentosRouter.post(
  "/atestados",
  requireModulo("documentos"),
  asyncHandler(async (req, res) => {
    const prontuarioId = Number(req.params.prontuarioId);
    // Só o médico do atendimento emite; vale mesmo com a consulta finalizada (pedido depois).
    const pr = getProntuarioOrThrow(prontuarioId, req);
    const v = valoresAtestado(atestadoNovoSchema.parse(req.body));
    const info = getDb()
      .prepare(
        `INSERT INTO atestados
           (prontuario_id, paciente_id, medico_id, tipo, para, acompanhante_nome, acompanhante_documento,
            data_referencia, hora_inicio, hora_fim, dias_afastamento, cid_codigo, cid_descricao, texto_livre,
            emitido_em, emitido_por, apos_finalizar)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now', 'localtime'), ?, ?)`,
      )
      .run(
        prontuarioId,
        pr.paciente_id,
        pr.medico_id,
        v.tipo,
        v.para,
        v.acompanhante_nome,
        v.acompanhante_documento,
        v.data_referencia,
        v.hora_inicio,
        v.hora_fim,
        v.dias_afastamento,
        v.cid_codigo,
        v.cid_descricao,
        v.texto_livre,
        req.usuario!.id,
        consultaFinalizada(prontuarioId) ? 1 : 0,
      );
    res.json({ id: Number(info.lastInsertRowid), atestados: listarAtestados(prontuarioId) });
  }),
);

/**
 * Excluir: só com a consulta aberta. Exceção: o que foi emitido DEPOIS de finalizar pode ser
 * excluído no mesmo dia por quem emitiu (para corrigir um engano na hora).
 */
documentosRouter.delete(
  "/atestados/:atestadoId",
  requireModulo("documentos"),
  asyncHandler(async (req, res) => {
    const prontuarioId = Number(req.params.prontuarioId);
    getProntuarioOrThrow(prontuarioId, req);
    const id = Number(req.params.atestadoId);
    assertAtestadoEditavel(prontuarioId, id, req.usuario!.id);
    getDb().prepare(`DELETE FROM atestados WHERE id = ?`).run(id);
    res.json({ atestados: listarAtestados(prontuarioId) });
  }),
);

// Excluir receita / pedido / relatório: só com a consulta aberta (depois de finalizar é prontuário).
documentosRouter.delete(
  "/receita/:receitaId",
  requireModulo("receituario"),
  asyncHandler(async (req, res) => {
    const prontuarioId = Number(req.params.prontuarioId);
    getProntuarioOrThrow(prontuarioId, req);
    assertConsultaEditavel(prontuarioId);
    const id = Number(req.params.receitaId);
    const db = getDb();
    const existe = db.prepare(`SELECT 1 FROM receitas WHERE id = ? AND prontuario_id = ?`).get(id, prontuarioId);
    if (!existe) {
      res.status(404).json({ error: "Receita não encontrada neste atendimento" });
      return;
    }
    db.transaction(() => {
      db.prepare(`DELETE FROM receita_itens WHERE receita_id = ?`).run(id);
      db.prepare(`DELETE FROM receitas WHERE id = ?`).run(id);
    })();
    res.json(loadReceita(prontuarioId));
  }),
);

documentosRouter.delete(
  "/pedido-exame/:pedidoId",
  requireModulo("documentos"),
  asyncHandler(async (req, res) => {
    const prontuarioId = Number(req.params.prontuarioId);
    getProntuarioOrThrow(prontuarioId, req);
    assertConsultaEditavel(prontuarioId);
    const r = getDb()
      .prepare(`DELETE FROM pedidos_exame WHERE id = ? AND prontuario_id = ?`)
      .run(Number(req.params.pedidoId), prontuarioId);
    if (!r.changes) {
      res.status(404).json({ error: "Pedido não encontrado neste atendimento" });
      return;
    }
    res.json(loadPedido(prontuarioId));
  }),
);

documentosRouter.delete(
  "/relatorio/:relatorioId",
  requireModulo("documentos"),
  asyncHandler(async (req, res) => {
    const prontuarioId = Number(req.params.prontuarioId);
    getProntuarioOrThrow(prontuarioId, req);
    assertConsultaEditavel(prontuarioId);
    const r = getDb()
      .prepare(`DELETE FROM relatorios WHERE id = ? AND prontuario_id = ?`)
      .run(Number(req.params.relatorioId), prontuarioId);
    if (!r.changes) {
      res.status(404).json({ error: "Relatório não encontrado neste atendimento" });
      return;
    }
    res.json(loadRelatorio(prontuarioId));
  }),
);
