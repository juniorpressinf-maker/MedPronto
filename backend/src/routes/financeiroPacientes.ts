import { Router } from "express";
import { z } from "zod";
import { requireAuth, requireModulo } from "../auth/middleware.js";
import { asyncHandler } from "../middleware/asyncHandler.js";
import { contasGerencial, extratoPaciente, pacientesGerencial } from "../services/financeiroPacientes.js";

/** Contas de pacientes (leitura) e extrato — /api/financeiro-pacientes. */
export const financeiroPacientesRouter = Router();

financeiroPacientesRouter.use(requireAuth(), requireModulo("cobranca", "cobranca_relatorios"));

const dataIso = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const filtroSchema = z.object({
  busca: z.string().max(100).optional(),
  situacao: z.enum(["abertas", "vencidas", "pagas", "convenio", "todas"]).optional(),
  de: dataIso.optional(),
  ate: dataIso.optional(),
  medico_id: z.coerce.number().int().positive().optional(),
  convenio_id: z.coerce.number().int().positive().optional(),
});

function filtro(q: Record<string, unknown>) {
  const limpo = Object.fromEntries(
    Object.entries(q).filter(([, v]) => typeof v === "string" && v.trim() !== ""),
  );
  return filtroSchema.parse(limpo);
}

financeiroPacientesRouter.get(
  "/contas",
  asyncHandler(async (req, res) => {
    res.json(contasGerencial(filtro(req.query as Record<string, unknown>)));
  }),
);

financeiroPacientesRouter.get(
  "/pacientes",
  asyncHandler(async (req, res) => {
    res.json(pacientesGerencial(filtro(req.query as Record<string, unknown>)));
  }),
);

financeiroPacientesRouter.get(
  "/pacientes/:id/extrato",
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: "Paciente inválido" });
      return;
    }
    res.json(extratoPaciente(id));
  }),
);
