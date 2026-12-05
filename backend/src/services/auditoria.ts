/**
 * Auditoria completa (trazida do CliniCar, 28/11/2026).
 *
 * Toda requisição que altera dados (POST/PUT/PATCH/DELETE em /api) e deu certo
 * vira uma linha em `auditoria`: quem, quando, IP, ação, paciente e, quando o
 * registro tem tabela, só os campos que mudaram (antes → depois).
 * Leituras de prontuário, login etc. continuam em `log_acesso`; a tela junta as duas.
 * Texto clínico (anamnese, conduta...) aparece só como "(oculto)": mostra QUE mudou, não o conteúdo.
 */
import type Database from "better-sqlite3";
import type { NextFunction, Request, Response } from "express";
import { getDb } from "../db/index.js";
import { arquivosParaPeriodo } from "./auditoriaArquivo.js";

type Regra = {
  m: "POST" | "PUT" | "PATCH" | "DELETE";
  re: RegExp;
  acao: string;
  /** SELECT do registro pelo id (antes/depois). `?` = id da URL ou da resposta. */
  sql?: string;
  /** grupo da regex com o id (padrão 1); 0 = id vem da resposta ({ id }) */
  grupo?: number;
  /** SELECT paciente_id quando o registro não tem a coluna */
  pac?: string;
  /** não registra (rascunho automático, ruído) */
  ignorar?: boolean;
  /** mesma ação no mesmo registro pelo mesmo usuário em 5 min atualiza a linha (salvamentos repetidos) */
  agrupar?: boolean;
};

const porId = (t: string) => `SELECT * FROM ${t} WHERE id = ?`;
const PAC_AGENDAMENTO = "SELECT paciente_id FROM agendamentos WHERE id = ?";
const PAC_PRONTUARIO = "SELECT paciente_id FROM prontuarios WHERE id = ?";
const PAC_CONTA = "SELECT paciente_id FROM contas_atendimento WHERE id = ?";
const PAC_PROPRIO = "SELECT ? AS paciente_id";
const CLINICA = "SELECT * FROM clinica WHERE ? IS NOT NULL ORDER BY id LIMIT 1";

/** Ordem importa: a primeira que casar vale. Caminhos relativos a /api. */
const REGRAS: Regra[] = [
  // ---- ruído / já registrado em log_acesso
  { m: "POST", re: /^\/auth\//, acao: "", ignorar: true },
  { m: "POST", re: /^\/licenca/, acao: "", ignorar: true },
  { m: "DELETE", re: /^\/licenca/, acao: "", ignorar: true },
  { m: "POST", re: /^\/chat\/conversas\/\d+\/mensagens$/, acao: "", ignorar: true },
  { m: "POST", re: /^\/chat\/conversas$/, acao: "", ignorar: true },
  { m: "PUT", re: /^\/chat\/minha-foto$/, acao: "usuario_foto_alterada" },
  { m: "DELETE", re: /^\/chat\/minha-foto$/, acao: "usuario_foto_removida" },
  { m: "POST", re: /^\/prontuarios\/\d+\/receita\/memoria\/ocultar$/, acao: "", ignorar: true },
  { m: "POST", re: /^\/fichas-template\/(\d+\/)?pdf$/, acao: "", ignorar: true }, // pré-visualização
  { m: "POST", re: /^\/transcricao\//, acao: "", ignorar: true },
  { m: "POST", re: /^\/diagnostico\//, acao: "", ignorar: true },

  // ---- agenda
  { m: "POST", re: /^\/agendamentos\/?$/, acao: "agendamento_criado", sql: porId("agendamentos"), grupo: 0 },
  { m: "PATCH", re: /^\/agendamentos\/(\d+)\/status$/, acao: "agendamento_status", sql: porId("agendamentos") },
  { m: "PATCH", re: /^\/agendamentos\/(\d+)\/agenda$/, acao: "agendamento_alterado", sql: porId("agendamentos") },
  { m: "POST", re: /^\/agendamentos\/(\d+)\/mover$/, acao: "agendamento_remarcado", sql: porId("agendamentos") },
  { m: "POST", re: /^\/agendamentos\/(\d+)\/trocar$/, acao: "agendamento_trocado", sql: porId("agendamentos") },
  { m: "PATCH", re: /^\/agendamentos\/(\d+)\/procedimentos$/, acao: "agendamento_procedimentos", sql: "SELECT group_concat(p.nome, ', ') AS procedimentos FROM agendamento_procedimentos ap JOIN procedimentos p ON p.id = ap.procedimento_id WHERE ap.agendamento_id = ?", pac: PAC_AGENDAMENTO },
  { m: "PATCH", re: /^\/agendamentos\/(\d+)\/ficha$/, acao: "agendamento_ficha_alterada", sql: porId("agendamentos") },
  { m: "PATCH", re: /^\/agendamentos\/(\d+)\/exames-resultado\/\d+$/, acao: "laudo_vinculado", pac: PAC_AGENDAMENTO },
  { m: "DELETE", re: /^\/agendamentos\/(\d+)$/, acao: "agendamento_excluido", sql: porId("agendamentos") },
  { m: "POST", re: /^\/agenda-config\/tipos$/, acao: "agenda_tipo_criado", sql: porId("agendamento_tipos"), grupo: 0 },
  { m: "PATCH", re: /^\/agenda-config\/tipos\/(\d+)$/, acao: "agenda_tipo_alterado", sql: porId("agendamento_tipos") },
  { m: "DELETE", re: /^\/agenda-config\/tipos\/(\d+)$/, acao: "agenda_tipo_excluido", sql: porId("agendamento_tipos") },
  { m: "POST", re: /^\/agenda-config\/bloqueios$/, acao: "agenda_bloqueio_criado", sql: porId("agenda_bloqueios"), grupo: 0 },
  { m: "DELETE", re: /^\/agenda-config\/bloqueios\/(\d+)$/, acao: "agenda_bloqueio_excluido", sql: porId("agenda_bloqueios") },
  { m: "PUT", re: /^\/agenda-config\/medicos\/(\d+)$/, acao: "agenda_medico_config" },
  { m: "PUT", re: /^\/agenda-config\/horario-padrao$/, acao: "agenda_horario_padrao" },

  // ---- prontuário e documentos do atendimento
  { m: "POST", re: /^\/prontuarios\/abrir$/, acao: "", ignorar: true }, // já em log_acesso (atendimento_aberto)
  { m: "PUT", re: /^\/prontuarios\/(\d+)\/receita$/, acao: "receita_salva", pac: PAC_PRONTUARIO, agrupar: true },
  { m: "PUT", re: /^\/prontuarios\/(\d+)\/pedido-exame\/categorias$/, acao: "exame_categoria_corrigida", pac: PAC_PRONTUARIO },
  { m: "PUT", re: /^\/prontuarios\/(\d+)\/pedido-exame$/, acao: "pedido_exame_salvo", pac: PAC_PRONTUARIO, agrupar: true },
  { m: "PUT", re: /^\/prontuarios\/(\d+)\/atestado$/, acao: "atestado_salvo", pac: PAC_PRONTUARIO, agrupar: true },
  { m: "POST", re: /^\/prontuarios\/(\d+)\/finalizar$/, acao: "prontuario_finalizado", sql: porId("prontuarios") },
  { m: "POST", re: /^\/prontuarios\/(\d+)\/retificar$/, acao: "prontuario_retificado", pac: PAC_PRONTUARIO },
  { m: "POST", re: /^\/prontuarios\/(\d+)\/cancelar-retificacao$/, acao: "retificacao_cancelada", pac: PAC_PRONTUARIO },
  { m: "PUT", re: /^\/prontuarios\/(\d+)$/, acao: "prontuario_salvo", sql: porId("prontuarios"), agrupar: true },

  // ---- ASO / admissional
  { m: "POST", re: /^\/admissionais\/?$/, acao: "admissional_criado", sql: porId("admissionais"), grupo: 0 },
  { m: "POST", re: /^\/admissionais\/abrir$/, acao: "", ignorar: true },
  { m: "PUT", re: /^\/admissionais\/(\d+)$/, acao: "admissional_salvo", sql: porId("admissionais"), agrupar: true },
  { m: "PATCH", re: /^\/admissionais\/(\d+)\/modelo$/, acao: "admissional_modelo_trocado", sql: porId("admissionais") },
  { m: "PATCH", re: /^\/admissionais\/(\d+)\/exame-anexo$/, acao: "admissional_exame_vinculado", sql: porId("admissionais") },
  { m: "POST", re: /^\/admissionais\/(\d+)\/finalizar$/, acao: "admissional_finalizado", sql: porId("admissionais") },
  { m: "POST", re: /^\/admissionais\/(\d+)\/retificar$/, acao: "admissional_retificado", sql: porId("admissionais") },
  { m: "POST", re: /^\/admissionais\/(\d+)\/cancelar-retificacao$/, acao: "admissional_retificacao_cancelada", sql: porId("admissionais") },

  // ---- exames anexados
  { m: "POST", re: /^\/exames\/paciente\/(\d+)$/, acao: "exame_anexado", pac: PAC_PROPRIO },
  { m: "PATCH", re: /^\/exames\/(\d+)$/, acao: "exame_atualizado", sql: porId("exames_anexos") },

  // ---- pacientes
  { m: "POST", re: /^\/pacientes\/?$/, acao: "paciente_criado", sql: porId("pacientes"), grupo: 0 },
  { m: "PUT", re: /^\/pacientes\/(\d+)$/, acao: "paciente_alterado", sql: porId("pacientes") },
  { m: "DELETE", re: /^\/pacientes\/(\d+)$/, acao: "paciente_excluido", sql: porId("pacientes") },

  // ---- cobrança
  { m: "POST", re: /^\/cobranca\/contas$/, acao: "conta_aberta", sql: porId("contas_atendimento"), grupo: 0 },
  { m: "PATCH", re: /^\/cobranca\/contas\/(\d+)$/, acao: "conta_alterada", sql: porId("contas_atendimento") },
  { m: "POST", re: /^\/cobranca\/contas\/(\d+)\/receber$/, acao: "conta_recebida", sql: porId("contas_atendimento") },
  { m: "POST", re: /^\/cobranca\/contas\/(\d+)\/pagamentos\/\d+\/estornar$/, acao: "conta_pagamento_estornado", sql: porId("contas_atendimento") },
  { m: "POST", re: /^\/cobranca\/contas\/(\d+)\/pagamentos$/, acao: "conta_pagamento", sql: porId("contas_atendimento") },
  { m: "PATCH", re: /^\/cobranca\/contas\/(\d+)\/convenio-guia$/, acao: "conta_guia_convenio", pac: PAC_CONTA },
  { m: "POST", re: /^\/cobranca\/contas\/(\d+)\/receber-convenio$/, acao: "convenio_repasse_recebido", sql: porId("contas_atendimento") },
  { m: "POST", re: /^\/cobranca\/contas\/(\d+)\/fechar$/, acao: "conta_fechada", sql: porId("contas_atendimento") },
  { m: "POST", re: /^\/cobranca\/contas\/(\d+)\/reabrir$/, acao: "conta_reaberta", sql: porId("contas_atendimento") },
  { m: "POST", re: /^\/cobranca\/contas\/(\d+)\/cancelar$/, acao: "conta_cancelada", sql: porId("contas_atendimento") },
  { m: "POST", re: /^\/cobranca\/contas\/(\d+)\/itens$/, acao: "conta_item_incluido", pac: PAC_CONTA },
  { m: "PATCH", re: /^\/cobranca\/contas\/\d+\/itens\/(\d+)$/, acao: "conta_item_alterado", sql: porId("conta_itens"), pac: "SELECT c.paciente_id FROM conta_itens i JOIN contas_atendimento c ON c.id = i.conta_id WHERE i.id = ?" },
  { m: "DELETE", re: /^\/cobranca\/contas\/\d+\/itens\/(\d+)$/, acao: "conta_item_excluido", sql: porId("conta_itens"), pac: "SELECT c.paciente_id FROM conta_itens i JOIN contas_atendimento c ON c.id = i.conta_id WHERE i.id = ?" },
  { m: "POST", re: /^\/cobranca\/convenios\/receber-lote$/, acao: "convenio_repasse_lote" },
  { m: "POST", re: /^\/cobranca\/convenios$/, acao: "convenio_criado", sql: porId("convenios"), grupo: 0 },
  { m: "PUT", re: /^\/cobranca\/convenios\/(\d+)$/, acao: "convenio_alterado", sql: porId("convenios") },
  { m: "DELETE", re: /^\/cobranca\/convenios\/(\d+)$/, acao: "convenio_desativado", sql: porId("convenios") },
  { m: "POST", re: /^\/cobranca\/procedimentos$/, acao: "procedimento_criado", sql: porId("procedimentos"), grupo: 0 },
  { m: "PUT", re: /^\/cobranca\/procedimentos\/(\d+)$/, acao: "procedimento_alterado", sql: porId("procedimentos") },
  { m: "DELETE", re: /^\/cobranca\/procedimentos\/(\d+)$/, acao: "procedimento_desativado", sql: porId("procedimentos") },
  { m: "PUT", re: /^\/cobranca\/precos$/, acao: "precos_alterados" },

  // ---- financeiro
  { m: "POST", re: /^\/contas-pagar\/?$/, acao: "conta_pagar_criada", sql: porId("contas_pagar"), grupo: 0 },
  { m: "POST", re: /^\/contas-pagar\/quitar$/, acao: "conta_pagar_paga" },
  { m: "POST", re: /^\/contas-pagar\/(\d+)\/estornar$/, acao: "conta_pagar_estornada", sql: porId("contas_pagar") },
  { m: "POST", re: /^\/contas-pagar\/fornecedores$/, acao: "fornecedor_criado", sql: porId("fornecedores"), grupo: 0 },
  { m: "PUT", re: /^\/contas-pagar\/(\d+)$/, acao: "conta_pagar_alterada", sql: porId("contas_pagar") },
  { m: "DELETE", re: /^\/contas-pagar\/(\d+)$/, acao: "conta_pagar_excluida", sql: porId("contas_pagar") },
  { m: "POST", re: /^\/caixa\/categorias$/, acao: "caixa_categoria_criada", sql: porId("caixa_categorias"), grupo: 0 },
  { m: "POST", re: /^\/caixa\/lancamentos$/, acao: "caixa_lancamento", sql: porId("caixa_movimentos"), grupo: 0 },
  { m: "DELETE", re: /^\/caixa\/lancamentos\/(\d+)$/, acao: "caixa_lancamento_excluido", sql: porId("caixa_movimentos") },

  // ---- cadastros
  { m: "POST", re: /^\/medicos\/?$/, acao: "medico_criado", sql: porId("usuarios"), grupo: 0 },
  { m: "PUT", re: /^\/medicos\/(\d+)\/impressao$/, acao: "medico_impressao", sql: "SELECT impressao_timbrado, timbrado_topo_mm, timbrado_rodape_mm FROM usuarios WHERE id = ?" },
  { m: "PUT", re: /^\/medicos\/(\d+)$/, acao: "medico_alterado", sql: porId("usuarios") },
  { m: "DELETE", re: /^\/medicos\/(\d+)$/, acao: "medico_excluido_api", sql: porId("usuarios") },
  { m: "POST", re: /^\/catalogo\//, acao: "catalogo_incluido" },
  { m: "PATCH", re: /^\/catalogo\/[a-z_]+\/(\d+)$/, acao: "catalogo_alterado", sql: porId("catalogo_itens") },
  { m: "POST", re: /^\/fichas-template\/?$/, acao: "modelo_ficha_criado", sql: porId("fichas_template"), grupo: 0 },
  { m: "POST", re: /^\/fichas-template\/(\d+)\/duplicar$/, acao: "modelo_ficha_duplicado" },
  { m: "POST", re: /^\/fichas-template\/(\d+)\/default$/, acao: "modelo_ficha_padrao", sql: porId("fichas_template") },
  { m: "PUT", re: /^\/fichas-template\/(\d+)$/, acao: "modelo_ficha_alterado", sql: porId("fichas_template") },
  { m: "PATCH", re: /^\/fichas-template\/(\d+)$/, acao: "modelo_ficha_alterado", sql: porId("fichas_template") },
  { m: "DELETE", re: /^\/fichas-template\/(\d+)$/, acao: "modelo_ficha_excluido", sql: porId("fichas_template") },

  // ---- configurações / usuários / WhatsApp
  { m: "POST", re: /^\/usuarios\/?$/, acao: "usuario_criado", sql: porId("usuarios"), grupo: 0 },
  { m: "PUT", re: /^\/usuarios\/(\d+)$/, acao: "usuario_alterado", sql: "SELECT u.*, (SELECT group_concat(modulo, ', ') FROM (SELECT modulo FROM usuario_permissoes WHERE usuario_id = u.id AND permitido = 1 ORDER BY modulo)) AS permissoes FROM usuarios u WHERE u.id = ?" },
  { m: "PUT", re: /^\/preferencias\/impressao$/, acao: "minha_impressao" },
  { m: "POST", re: /^\/clinica(.*)$/, acao: "clinica_alterada", sql: CLINICA },
  { m: "PUT", re: /^\/clinica(.*)$/, acao: "clinica_alterada", sql: CLINICA },
  { m: "PUT", re: /^\/whatsapp\/(config)$/, acao: "whatsapp_config", sql: "SELECT * FROM config_whatsapp WHERE ? IS NOT NULL ORDER BY id LIMIT 1" },
  { m: "PUT", re: /^\/whatsapp\/preparos\/(\d+)$/, acao: "whatsapp_preparo", sql: porId("procedimentos") },
  { m: "POST", re: /^\/whatsapp\/enviar\/(\d+)$/, acao: "whatsapp_envio_manual", pac: PAC_AGENDAMENTO },
  { m: "POST", re: /^\/whatsapp\/enviar-hoje$/, acao: "whatsapp_envio_hoje" },
  { m: "POST", re: /^\/whatsapp\/aniversariantes\/enviar$/, acao: "", ignorar: true }, // já em log_acesso
  { m: "POST", re: /^\/whatsapp\/enviar-amanha$/, acao: "whatsapp_envio_amanha" },
  { m: "PATCH", re: /^\/whatsapp\/agendamentos\/(\d+)\/confirmado$/, acao: "agendamento_confirmado", sql: porId("agendamentos") },
  { m: "POST", re: /^\/whatsapp\/novo-qr$/, acao: "whatsapp_novo_qr" },
  { m: "POST", re: /^\/whatsapp\/logout$/, acao: "whatsapp_logout" },
  { m: "POST", re: /^\/backup\/restaurar$/, acao: "backup_restaurado_api" },
  { m: "POST", re: /^\/remoto\/tunnel\/start$/, acao: "remoto_tunel_ligado" },
  { m: "POST", re: /^\/remoto\/tunnel\/stop$/, acao: "remoto_tunel_desligado" },
  { m: "POST", re: /^\/shutdown$/, acao: "sistema_desligado" },
];

/** Rótulos da tela (ações de log_acesso incluídas). */
export const ROTULOS_ACAO: Record<string, string> = {
  // log_acesso (já existiam no MedPronto)
  login_ok: "Entrou no sistema",
  login_falhou: "Login recusado",
  acesso_negado: "Acesso negado (sem permissão)",
  licenca_instalada: "Licença instalada",
  licenca_contra_senha: "Contra-senha da licença",
  licenca_removida: "Licença removida",
  atendimento_aberto: "Abriu atendimento (prontuário)",
  atendimento_finalizado: "Atendimento finalizado",
  prontuario_lido: "Leu prontuário",
  prontuario_historico_lido: "Viu histórico do paciente",
  paciente_atendimentos_lido: "Viu atendimentos do paciente",
  paciente_historico_exames_clinicos_lido: "Viu exames clínicos do paciente",
  exames_listados: "Listou exames do paciente",
  exame_aberto: "Abriu exame anexado",
  exame_resultado_vinculado: "Resultado de exame vinculado",
  documentos_lote_pdf: "Imprimiu documentos em lote",
  auditoria_consultada: "Consultou a auditoria",
  backup_gerado: "Backup gerado",
  backup_restaurado: "Backup restaurado",
  chat_conversa_criada: "Conversa do chat criada",
  catalogo_salvar: "Medicamento/exame salvo",
  catalogo_alterar: "Medicamento/exame alterado",
  cobranca_pagamento: "Pagamento (cobrança)",
  cobranca_fechamento: "Conta fechada (cobrança)",
  cobranca_estorno: "Pagamento estornado (cobrança)",
  cobranca_desconto: "Desconto (cobrança)",
  cobranca_reabrir: "Conta reaberta (cobrança)",
  cobranca_cancelar_conta: "Conta cancelada (cobrança)",
  cobranca_baixa_convenio: "Baixa do convênio (cobrança)",
  medico_excluido: "Médico excluído",
  agendamento_agenda_alterado: "Agendamento alterado",
  whatsapp_envio: "WhatsApp enviado",
  whatsapp_cron_manual: "WhatsApp: envio automático disparado",
  transcricao_liberar_microfone: "Transcrição: microfone liberado",
  // auditoria (alterações)
  usuario_foto_alterada: "Trocou a foto",
  usuario_foto_removida: "Removeu a foto",
  agendamento_criado: "Agendamento criado",
  agendamento_status: "Status do agendamento",
  agendamento_alterado: "Agendamento alterado",
  agendamento_remarcado: "Agendamento remarcado",
  agendamento_trocado: "Agendamentos trocados de lugar",
  agendamento_procedimentos: "Procedimentos do agendamento",
  agendamento_ficha_alterada: "Ficha do agendamento",
  agendamento_excluido: "Agendamento excluído",
  agendamento_confirmado: "Confirmação do agendamento",
  laudo_vinculado: "Laudo de exame",
  agenda_tipo_criado: "Tipo de agenda criado",
  agenda_tipo_alterado: "Tipo de agenda alterado",
  agenda_tipo_excluido: "Tipo de agenda excluído",
  agenda_bloqueio_criado: "Bloqueio de agenda criado",
  agenda_bloqueio_excluido: "Bloqueio de agenda excluído",
  agenda_medico_config: "Expediente do médico",
  agenda_horario_padrao: "Horário padrão da agenda",
  receita_salva: "Receita salva",
  pedido_exame_salvo: "Pedido de exame salvo",
  atestado_salvo: "Atestado salvo",
  exame_categoria_corrigida: "Exame: laboratório/imagem corrigido",
  prontuario_salvo: "Prontuário salvo",
  prontuario_finalizado: "Prontuário finalizado",
  prontuario_retificado: "Retificação aberta",
  retificacao_cancelada: "Desistiu da retificação",
  admissional_criado: "ASO criado",
  admissional_salvo: "ASO salvo",
  admissional_modelo_trocado: "Modelo do ASO trocado",
  admissional_exame_vinculado: "Exame vinculado ao ASO",
  admissional_finalizado: "ASO finalizado",
  admissional_retificado: "ASO: retificação aberta",
  admissional_retificacao_cancelada: "ASO: desistiu da retificação",
  exame_anexado: "Exame anexado",
  exame_atualizado: "Exame anexado alterado",
  paciente_criado: "Paciente cadastrado",
  paciente_alterado: "Paciente alterado",
  paciente_excluido: "Paciente excluído",
  conta_aberta: "Conta aberta",
  conta_alterada: "Conta alterada (convênio/desconto)",
  conta_recebida: "Conta recebida",
  conta_pagamento: "Pagamento na conta",
  conta_pagamento_estornado: "Pagamento estornado",
  conta_guia_convenio: "Guia do convênio",
  convenio_repasse_recebido: "Repasse do convênio recebido",
  convenio_repasse_lote: "Repasse do convênio (lote)",
  conta_fechada: "Conta fechada",
  conta_reaberta: "Conta reaberta",
  conta_cancelada: "Conta cancelada",
  conta_item_incluido: "Item incluído na conta",
  conta_item_alterado: "Item da conta alterado",
  conta_item_excluido: "Item da conta excluído",
  convenio_criado: "Convênio criado",
  convenio_alterado: "Convênio alterado",
  convenio_desativado: "Convênio desativado",
  procedimento_criado: "Procedimento criado",
  procedimento_alterado: "Procedimento alterado",
  procedimento_desativado: "Procedimento desativado",
  precos_alterados: "Tabela de preços alterada",
  conta_pagar_criada: "Conta a pagar criada",
  conta_pagar_paga: "Conta a pagar paga",
  conta_pagar_estornada: "Conta a pagar estornada",
  conta_pagar_alterada: "Conta a pagar alterada",
  conta_pagar_excluida: "Conta a pagar excluída",
  fornecedor_criado: "Fornecedor criado",
  caixa_categoria_criada: "Categoria do caixa criada",
  caixa_lancamento: "Lançamento no caixa",
  caixa_lancamento_excluido: "Lançamento do caixa excluído",
  medico_criado: "Médico cadastrado",
  medico_alterado: "Médico alterado",
  medico_impressao: "Impressão do médico",
  medico_excluido_api: "Médico excluído",
  catalogo_incluido: "Medicamento/exame incluído",
  catalogo_alterado: "Medicamento/exame alterado",
  modelo_ficha_criado: "Modelo de ficha criado",
  modelo_ficha_duplicado: "Modelo de ficha duplicado",
  modelo_ficha_padrao: "Modelo de ficha padrão",
  modelo_ficha_alterado: "Modelo de ficha alterado",
  modelo_ficha_excluido: "Modelo de ficha excluído",
  usuario_criado: "Usuário criado",
  usuario_alterado: "Usuário alterado (dados/permissões)",
  minha_impressao: "Impressão (preferência própria)",
  clinica_alterada: "Dados da clínica",
  whatsapp_config: "Configuração do WhatsApp",
  whatsapp_preparo: "Preparo do procedimento (WhatsApp)",
  whatsapp_envio_manual: "WhatsApp enviado (manual)",
  whatsapp_envio_hoje: "WhatsApp: enviar hoje",
  whatsapp_aniversario_manual: "WhatsApp: parabéns enviados (manual)",
  whatsapp_envio_amanha: "WhatsApp: enviar amanhã",
  whatsapp_novo_qr: "WhatsApp: novo QR",
  whatsapp_logout: "WhatsApp desconectado",
  backup_restaurado_api: "Backup restaurado",
  remoto_tunel_ligado: "Acesso pela internet ligado (túnel)",
  remoto_tunel_desligado: "Acesso pela internet desligado (túnel)",
  sistema_desligado: "Sistema desligado",
  outro: "Outra alteração",
};

export function rotuloAcao(acao: string): string {
  return ROTULOS_ACAO[acao] ?? acao.replace(/_/g, " ");
}

// ---------------------------------------------------------------------------
// Limpeza: nada de senha, foto, arquivo ou conteúdo clínico na auditoria.
// ---------------------------------------------------------------------------

// MedPronto: texto clínico do prontuário/ASO também fica oculto (mostra QUE mudou, não o conteúdo).
const CAMPO_OCULTO =
  /senha|hash|salt|token|secret|foto|logo|arquivo_base64|base64|conteudo|dados_json|^dados$|snapshot|corpo_html|^html$|assinatura_img|queixa|anamnese|exame_fisico|hipotese|conduta|^plano$|restricoes_texto|cid_descricao|documento_path|arquivo_path|caminho/i;
const IGNORAR_DIFF = new Set(["updated_at", "created_at", "atualizado_em"]);

function limparValor(v: unknown): unknown {
  if (typeof v === "string") return v.length > 300 ? `${v.slice(0, 300)}…` : v;
  if (Array.isArray(v)) return v.length > 30 ? `[${v.length} itens]` : v.map(limparValor);
  if (v && typeof v === "object") return limparObjeto(v as Record<string, unknown>);
  return v;
}

export function limparObjeto(obj: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    out[k] = CAMPO_OCULTO.test(k) ? "(oculto)" : limparValor(v);
  }
  return out;
}

/** Só os campos que mudaram (com o valor de antes e o de depois). */
export function diferencas(
  antes: Record<string, unknown> | null,
  depois: Record<string, unknown> | null,
): { antes: Record<string, unknown> | null; depois: Record<string, unknown> | null } {
  if (!antes || !depois) {
    const so = antes ?? depois;
    if (!so) return { antes: null, depois: null };
    const cheio = Object.fromEntries(
      Object.entries(so).filter(([k, v]) => v !== null && v !== "" && !IGNORAR_DIFF.has(k)),
    );
    const limpo = limparObjeto(cheio);
    return antes ? { antes: limpo, depois: null } : { antes: null, depois: limpo };
  }
  const a: Record<string, unknown> = {};
  const d: Record<string, unknown> = {};
  for (const k of new Set([...Object.keys(antes), ...Object.keys(depois)])) {
    if (IGNORAR_DIFF.has(k)) continue;
    if (JSON.stringify(antes[k] ?? null) === JSON.stringify(depois[k] ?? null)) continue;
    a[k] = antes[k] ?? null;
    d[k] = depois[k] ?? null;
  }
  if (!Object.keys(d).length) return { antes: null, depois: null };
  return { antes: limparObjeto(a), depois: limparObjeto(d) };
}

// ---------------------------------------------------------------------------
// Gravação
// ---------------------------------------------------------------------------

export function registrarAuditoria(
  opts: {
    usuarioId: number | null;
    acao: string;
    entidade?: string | null;
    entidadeId?: number | null;
    pacienteId?: number | null;
    antes?: Record<string, unknown> | null;
    depois?: Record<string, unknown> | null;
    detalhe?: string | null;
    ip?: string | null;
    agrupar?: boolean;
  },
  db: Database.Database = getDb(),
): void {
  const antes = opts.antes && Object.keys(opts.antes).length ? JSON.stringify(opts.antes) : null;
  const depois = opts.depois && Object.keys(opts.depois).length ? JSON.stringify(opts.depois) : null;
  const entidade = opts.entidade ?? "api";
  const pacienteId =
    opts.pacienteId != null && db.prepare("SELECT 1 FROM pacientes WHERE id = ?").get(opts.pacienteId)
      ? opts.pacienteId
      : null;
  if (opts.agrupar) {
    const r = db
      .prepare(
        `SELECT id FROM auditoria
          WHERE acao = ? AND IFNULL(usuario_id, 0) = IFNULL(?, 0)
            AND IFNULL(entidade_id, 0) = IFNULL(?, 0) AND entidade IS ?
            AND created_at >= datetime('now','localtime','-5 minutes')
          ORDER BY id DESC LIMIT 1`,
      )
      .get(opts.acao, opts.usuarioId, opts.entidadeId ?? null, entidade) as
      | { id: number }
      | undefined;
    if (r) {
      db.prepare(
        `UPDATE auditoria SET depois_json = COALESCE(?, depois_json), detalhe = COALESCE(?, detalhe),
                created_at = datetime('now','localtime') WHERE id = ?`,
      ).run(depois, opts.detalhe ?? null, r.id);
      return;
    }
  }
  db.prepare(
    `INSERT INTO auditoria
      (entidade, entidade_id, acao, usuario_id, paciente_id, antes_json, depois_json, detalhe, ip)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    entidade,
    opts.entidadeId ?? null,
    opts.acao,
    opts.usuarioId,
    pacienteId,
    antes,
    depois,
    opts.detalhe ?? null,
    opts.ip ?? null,
  );
}

function lerLinha(db: Database.Database, sql: string, id: unknown): Record<string, unknown> | null {
  try {
    return (db.prepare(sql).get(id) as Record<string, unknown> | undefined) ?? null;
  } catch {
    return null;
  }
}

function pacienteDe(
  db: Database.Database,
  regra: Regra | undefined,
  id: unknown,
  linha: Record<string, unknown> | null,
  body: unknown,
  tabelaPacientes: boolean,
): number | null {
  if (tabelaPacientes && typeof id === "number") return id;
  const doRow = linha?.paciente_id;
  if (typeof doRow === "number") return doRow;
  if (regra?.pac && id != null) {
    const r = lerLinha(db, regra.pac, id);
    if (r && typeof r.paciente_id === "number") return r.paciente_id;
  }
  const b = body as { paciente_id?: unknown } | null;
  return typeof b?.paciente_id === "number" ? b.paciente_id : null;
}

function idDaResposta(corpo: unknown): number | null {
  if (!corpo || typeof corpo !== "object") return null;
  const o = corpo as Record<string, unknown>;
  for (const k of ["id", "agendamento_id", "paciente_id"]) {
    if (typeof o[k] === "number") return o[k] as number;
  }
  return null;
}

/** Resumo do que foi enviado, para ações sem tabela (ex.: valor recebido, forma). */
function resumoCorpo(body: unknown): string | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const limpo = limparObjeto(body as Record<string, unknown>);
  if (!Object.keys(limpo).length) return null;
  const txt = JSON.stringify(limpo);
  return txt.length > 1500 ? `${txt.slice(0, 1500)}…` : txt;
}

const METODOS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/**
 * Middleware do /api: guarda o "antes" antes do handler e grava a auditoria
 * quando a resposta sai com sucesso. Nunca derruba a requisição.
 */
export function auditoriaMiddleware() {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!METODOS.has(req.method)) {
      next();
      return;
    }
    const caminho = req.path;
    const regra = REGRAS.find((r) => r.m === req.method && r.re.test(caminho));
    if (regra?.ignorar) {
      next();
      return;
    }
    let antes: Record<string, unknown> | null = null;
    let idUrl: string | number | null = null;
    try {
      const grupo = regra?.grupo ?? 1;
      if (regra && grupo > 0) {
        const m = regra.re.exec(caminho);
        const bruto = m?.[grupo];
        if (bruto != null) idUrl = /^\d+$/.test(bruto) ? Number(bruto) : bruto;
      }
      if (regra?.sql && idUrl != null) antes = lerLinha(getDb(), regra.sql, idUrl);
    } catch {
      /* auditoria nunca impede a ação */
    }

    let corpoResposta: unknown = null;
    const jsonOriginal = res.json.bind(res);
    res.json = ((corpo: unknown) => {
      corpoResposta = corpo;
      return jsonOriginal(corpo);
    }) as Response["json"];

    res.on("finish", () => {
      if (res.statusCode >= 400) return;
      try {
        const db = getDb();
        const id = idUrl ?? (regra && (regra.grupo ?? 1) === 0 ? idDaResposta(corpoResposta) : null);
        const depois = regra?.sql && id != null && req.method !== "DELETE" ? lerLinha(db, regra.sql, id) : null;
        const tabela = regra?.sql?.match(/FROM (\w+)/)?.[1] ?? null;
        const diff = regra?.sql ? diferencas(antes, depois) : { antes: null, depois: null };
        const semDiff = !diff.antes && !diff.depois;
        const usuarioId = req.usuario?.logado ? req.usuario.id : null;
        registrarAuditoria(
          {
            usuarioId,
            acao: regra?.acao ?? "outro",
            entidade: tabela ?? (regra ? null : `${req.method} ${caminho}`),
            entidadeId: typeof id === "number" ? id : null,
            pacienteId: pacienteDe(db, regra, id, depois ?? antes, req.body, tabela === "pacientes"),
            antes: diff.antes,
            depois: diff.depois,
            detalhe: semDiff ? resumoCorpo(req.body) : null,
            ip: req.ip ?? null,
            agrupar: regra?.agrupar,
          },
          db,
        );
      } catch {
        /* ignora: tabela indisponível ou registro já excluído */
      }
    });
    next();
  };
}

// ---------------------------------------------------------------------------
// Consulta (tela Auditoria): auditoria + log_acesso juntos
// ---------------------------------------------------------------------------

export type ItemAuditoria = {
  fonte: "alteracao" | "acesso";
  id: number;
  created_at: string;
  usuario_id: number | null;
  usuario_nome: string | null;
  paciente_id: number | null;
  paciente_nome: string | null;
  acao: string;
  acao_rotulo: string;
  entidade: string | null;
  entidade_id: number | null;
  antes: Record<string, unknown> | null;
  depois: Record<string, unknown> | null;
  detalhe: string | null;
  ip: string | null;
};

export type FiltroAuditoria = {
  de?: string;
  ate?: string;
  usuario_id?: number;
  paciente_id?: number;
  acao?: string;
  tipo?: "alteracao" | "acesso";
  q?: string;
  limit?: number;
  offset?: number;
};

const UNIAO = `
  SELECT 'alteracao' AS fonte, a.id, a.created_at, a.usuario_id, a.paciente_id, a.acao,
         a.entidade, a.entidade_id, a.antes_json, a.depois_json, a.detalhe, a.ip
    FROM auditoria a
  UNION ALL
  SELECT 'acesso' AS fonte, l.id, l.created_at, l.usuario_id, l.paciente_id, l.acao,
         NULL, NULL, NULL, NULL, l.detalhe, NULL
    FROM log_acesso l`;

export function listarAuditoria(
  f: FiltroAuditoria,
  db: Database.Database = getDb(),
): { total: number; itens: ItemAuditoria[] } {
  const where: string[] = [];
  const vals: unknown[] = [];
  if (f.de) {
    where.push("x.created_at >= ?");
    vals.push(`${f.de} 00:00:00`);
  }
  if (f.ate) {
    where.push("x.created_at <= ?");
    vals.push(`${f.ate} 23:59:59`);
  }
  if (f.usuario_id) {
    where.push("x.usuario_id = ?");
    vals.push(f.usuario_id);
  }
  if (f.paciente_id) {
    where.push("x.paciente_id = ?");
    vals.push(f.paciente_id);
  }
  if (f.acao) {
    where.push("x.acao = ?");
    vals.push(f.acao);
  }
  if (f.tipo) {
    where.push("x.fonte = ?");
    vals.push(f.tipo);
  }
  const termo = f.q?.trim().toLowerCase();
  if (termo) {
    // Também acha pelo rótulo da ação ("remarcado", "estornado"...).
    const acoes = Object.entries(ROTULOS_ACAO)
      .filter(([, r]) => r.toLowerCase().includes(termo))
      .map(([k]) => k);
    const like = `%${termo}%`;
    where.push(
      `(lower(IFNULL(u.nome,'')) LIKE ? OR lower(IFNULL(p.nome,'')) LIKE ? OR lower(x.acao) LIKE ?
        OR lower(IFNULL(x.detalhe,'')) LIKE ? OR lower(IFNULL(x.antes_json,'')) LIKE ? OR lower(IFNULL(x.depois_json,'')) LIKE ?
        ${acoes.length ? `OR x.acao IN (${acoes.map(() => "?").join(",")})` : ""})`,
    );
    vals.push(like, like, like, like, like, like, ...acoes);
  }
  // Período mais antigo que 2 anos: junta também os arquivos anuais (auditoriaArquivo.ts).
  const arquivos = arquivosParaPeriodo(f.de, f.ate, db);
  const anexados: string[] = [];
  for (const [i, arq] of arquivos.entries()) {
    try {
      db.prepare(`ATTACH DATABASE ? AS arq_${i}`).run(arq);
      anexados.push(`arq_${i}`);
    } catch {
      /* arquivo ilegível: segue sem ele */
    }
  }
  try {
    return consultarUniao(db, f, where, vals, anexados);
  } finally {
    for (const a of anexados) {
      try {
        db.prepare(`DETACH DATABASE ${a}`).run();
      } catch {
        /* ignore */
      }
    }
  }
}

function consultarUniao(
  db: Database.Database,
  f: FiltroAuditoria,
  where: string[],
  vals: unknown[],
  anexados: string[],
): { total: number; itens: ItemAuditoria[] } {
  const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
  const extras = anexados
    .map(
      (a) => `
  UNION ALL
  SELECT 'alteracao' AS fonte, a.id, a.created_at, a.usuario_id, a.paciente_id, a.acao,
         a.entidade, a.entidade_id, a.antes_json, a.depois_json, a.detalhe, a.ip
    FROM ${a}.auditoria a
  UNION ALL
  SELECT 'acesso' AS fonte, l.id, l.created_at, l.usuario_id, l.paciente_id, l.acao,
         NULL, NULL, NULL, NULL, l.detalhe, NULL
    FROM ${a}.log_acesso l`,
    )
    .join("");
  const from = `FROM (${UNIAO}${extras}) x
    LEFT JOIN usuarios u ON u.id = x.usuario_id
    LEFT JOIN pacientes p ON p.id = x.paciente_id
    ${whereSql}`;
  const total = (db.prepare(`SELECT COUNT(*) AS n ${from}`).get(...vals) as { n: number }).n;
  const limit = Math.min(Math.max(f.limit ?? 200, 1), 1000);
  const offset = Math.max(f.offset ?? 0, 0);
  const rows = db
    .prepare(
      `SELECT x.*, u.nome AS usuario_nome, p.nome AS paciente_nome ${from}
       ORDER BY x.created_at DESC, x.id DESC LIMIT ? OFFSET ?`,
    )
    .all(...vals, limit, offset) as (Omit<ItemAuditoria, "antes" | "depois" | "acao_rotulo"> & {
    antes_json: string | null;
    depois_json: string | null;
  })[];
  const parse = (s: string | null) => {
    if (!s) return null;
    try {
      return JSON.parse(s) as Record<string, unknown>;
    } catch {
      return null;
    }
  };
  return {
    total,
    itens: rows.map(({ antes_json, depois_json, ...r }) => ({
      ...r,
      acao_rotulo: rotuloAcao(r.acao),
      antes: parse(antes_json),
      depois: parse(depois_json),
    })),
  };
}

export function opcoesAuditoria(db: Database.Database = getDb()): {
  acoes: { acao: string; rotulo: string; n: number }[];
  usuarios: { id: number; nome: string }[];
} {
  const acoes = db
    .prepare(
      `SELECT acao, COUNT(*) AS n FROM (SELECT acao FROM auditoria UNION ALL SELECT acao FROM log_acesso)
       GROUP BY acao`,
    )
    .all() as { acao: string; n: number }[];
  const usuarios = db.prepare("SELECT id, nome FROM usuarios ORDER BY nome").all() as {
    id: number;
    nome: string;
  }[];
  return {
    acoes: acoes
      .map((a) => ({ ...a, rotulo: rotuloAcao(a.acao) }))
      .sort((x, y) => x.rotulo.localeCompare(y.rotulo, "pt-BR")),
    usuarios,
  };
}
