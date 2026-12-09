import type { Request } from "express";
import { Router } from "express";
import { admissionaisRouter } from "./admissionais.js";
import { agendamentosRouter } from "./agendamentos.js";
import { agendaConfigRouter } from "./agendaConfig.js";
import { auditoriaRouter } from "./auditoria.js";
import { auditoriaMiddleware } from "../services/auditoria.js";
import { registrarRelatoTerminal } from "../services/monitorLentidao.js";
import { authRouter } from "./auth.js";
import { backupRouter } from "./backup.js";
import { cidRouter } from "./cid.js";
import { catalogoRouter } from "./catalogo.js";
import { clinicaRouter } from "./clinica.js";
import { cobrancaRouter } from "./cobranca.js";
import { dashboardRouter } from "./dashboard.js";
import { caixaRouter, contasPagarRouter } from "./financeiro.js";
import { financeiroPacientesRouter } from "./financeiroPacientes.js";
import { documentosRouter } from "./documentos.js";
import { examesAnexosRouter } from "./examesAnexos.js";
import { fichasTemplateRouter } from "./fichasTemplate.js";
import { healthRouter } from "./health.js";
import { licencaRouter } from "./licenca.js";
import { medicosRouter } from "./medicos.js";
import { pacientesRouter } from "./pacientes.js";
import { prontuariosRouter } from "./prontuarios.js";
import { remotoRouter } from "./remoto.js";
import { whatsappRouter } from "./whatsapp.js";
import { chatRouter } from "./chat.js";
import { preferenciasRouter } from "./preferencias.js";
import { transcricaoRouter } from "./transcricao.js";
import { usuariosRouter } from "./usuarios.js";

export const apiRouter = Router();

// Auditoria completa: toda alteração (POST/PUT/PATCH/DELETE) com antes → depois.
apiRouter.use(auditoriaMiddleware());
apiRouter.use(healthRouter);

// Terminal relata falhas/lentidão vistas no navegador (enviado quando a conexão volta).
apiRouter.post("/diagnostico/terminal", (req, res) => {
  const eventos = Array.isArray(req.body?.eventos) ? req.body.eventos : [];
  registrarRelatoTerminal(req, eventos);
  res.status(204).end();
});
apiRouter.use("/dashboard", dashboardRouter);
apiRouter.use("/auth", authRouter);
apiRouter.use("/clinica", clinicaRouter);
apiRouter.use("/cid", cidRouter);
apiRouter.use("/catalogo", catalogoRouter);
apiRouter.use("/backup", backupRouter);
apiRouter.use("/remoto", remotoRouter);
apiRouter.use("/licenca", licencaRouter);
apiRouter.use("/auditoria", auditoriaRouter);
apiRouter.use("/usuarios", usuariosRouter);
apiRouter.use("/medicos", medicosRouter);
apiRouter.use("/pacientes", pacientesRouter);
apiRouter.use("/exames", examesAnexosRouter);
apiRouter.use("/fichas-template", fichasTemplateRouter);
apiRouter.use("/agendamentos", agendamentosRouter);
apiRouter.use("/agenda-config", agendaConfigRouter);
apiRouter.use("/admissionais", admissionaisRouter);
apiRouter.use("/prontuarios", prontuariosRouter);
apiRouter.use("/prontuarios/:prontuarioId", documentosRouter);
apiRouter.use("/cobranca", cobrancaRouter);
apiRouter.use("/contas-pagar", contasPagarRouter);
apiRouter.use("/financeiro-pacientes", financeiroPacientesRouter);
apiRouter.use("/caixa", caixaRouter);
apiRouter.use("/whatsapp", whatsappRouter);
apiRouter.use("/chat", chatRouter);
apiRouter.use("/preferencias", preferenciasRouter);
apiRouter.use("/transcricao", transcricaoRouter);

function isLocalShutdownRequest(req: Request): boolean {
  const ip = String(req.ip ?? req.socket.remoteAddress ?? "").trim();
  return (
    ip === "127.0.0.1" ||
    ip === "::1" ||
    ip === "::ffff:127.0.0.1" ||
    ip.endsWith("127.0.0.1")
  );
}

apiRouter.post("/shutdown", (req, res) => {
  if (!isLocalShutdownRequest(req)) {
    res.status(403).json({ error: "Encerramento permitido apenas localmente" });
    return;
  }
  res.json({ ok: true, message: "encerrando" });
  setTimeout(() => process.exit(0), 300);
});
