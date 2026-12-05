import { Router } from "express";
import { z } from "zod";
import { requireAuth, requireModulo } from "../auth/middleware.js";
import { asyncHandler } from "../middleware/asyncHandler.js";
import { listarAuditoria, opcoesAuditoria } from "../services/auditoria.js";
import { logAcesso } from "../services/logAcesso.js";

export const auditoriaRouter = Router();

auditoriaRouter.use(requireAuth(), requireModulo("usuarios"));

const dataIso = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

const filtroSchema = z.object({
  de: dataIso.optional(),
  ate: dataIso.optional(),
  usuario_id: z.coerce.number().int().positive().optional(),
  paciente_id: z.coerce.number().int().positive().optional(),
  acao: z.string().max(80).optional(),
  tipo: z.enum(["alteracao", "acesso"]).optional(),
  q: z.string().max(120).optional(),
  limit: z.coerce.number().int().optional(),
  offset: z.coerce.number().int().optional(),
});

/** Alterações (antes → depois) + acessos (log_acesso) juntos — molde CliniCar. */
auditoriaRouter.get(
  "/",
  asyncHandler(async (req, res) => {
    const parsed = filtroSchema.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({ error: "Parâmetros inválidos" });
      return;
    }
    const f = parsed.data;
    const r = listarAuditoria(f);
    // Consultar a auditoria também fica registrado (só a 1ª página).
    if (!f.offset) {
      logAcesso({
        usuarioId: req.usuario!.id,
        pacienteId: f.paciente_id ?? null,
        acao: "auditoria_consultada",
        detalhe: JSON.stringify({ ...f, limit: undefined, offset: undefined }),
      });
    }
    res.json(r);
  }),
);

/** Ações (com rótulo em português) e usuários para os filtros da tela. */
auditoriaRouter.get(
  "/opcoes",
  asyncHandler(async (_req, res) => {
    res.json(opcoesAuditoria());
  }),
);

/** Compatibilidade com a tela antiga. */
auditoriaRouter.get(
  "/acoes",
  asyncHandler(async (_req, res) => {
    res.json({ acoes: opcoesAuditoria().acoes });
  }),
);
