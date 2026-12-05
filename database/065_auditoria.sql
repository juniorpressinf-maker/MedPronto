-- Auditoria completa (trazida do CliniCar, 28/11/2026)
-- Toda alteração feita pelo sistema (incluir/alterar/excluir) com quem, quando, IP,
-- paciente e os campos que mudaram (antes → depois). Leituras seguem em log_acesso.
CREATE TABLE IF NOT EXISTS auditoria (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  entidade TEXT,
  entidade_id INTEGER,
  acao TEXT NOT NULL,
  usuario_id INTEGER REFERENCES usuarios (id) ON DELETE SET NULL,
  paciente_id INTEGER REFERENCES pacientes (id) ON DELETE SET NULL,
  antes_json TEXT,
  depois_json TEXT,
  detalhe TEXT,
  ip TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
);

CREATE INDEX IF NOT EXISTS idx_auditoria_data ON auditoria (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_auditoria_paciente ON auditoria (paciente_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_auditoria_acao ON auditoria (acao);
CREATE INDEX IF NOT EXISTS idx_auditoria_usuario ON auditoria (usuario_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_log_acesso_data ON log_acesso (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_log_acesso_paciente ON log_acesso (paciente_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_log_acesso_acao ON log_acesso (acao);
