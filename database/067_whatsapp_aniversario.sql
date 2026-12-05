-- Parabéns de aniversário no WhatsApp (trazido do CliniCar, 28/11/2026).
-- Envio diário (inclusive fim de semana/feriado) a partir da hora configurada.
ALTER TABLE config_whatsapp ADD COLUMN aniversario_ativo INTEGER NOT NULL DEFAULT 0;
ALTER TABLE config_whatsapp ADD COLUMN template_aniversario TEXT;
UPDATE config_whatsapp
SET template_aniversario = 'Olá {nome}! A equipe da {clinica} deseja a você um feliz aniversário, com muita saúde e alegria. 🎉'
WHERE template_aniversario IS NULL;

-- Paciente pode recusar a mensagem (padrão: recebe).
ALTER TABLE pacientes ADD COLUMN aceita_aniversario INTEGER NOT NULL DEFAULT 1;

-- Tipo da mensagem no log (evita mandar parabéns duas vezes no mesmo dia).
ALTER TABLE log_whatsapp ADD COLUMN tipo TEXT;
CREATE INDEX IF NOT EXISTS idx_log_whatsapp_tipo ON log_whatsapp (tipo, paciente_id, created_at);

INSERT OR IGNORE INTO app_meta (chave, valor) VALUES ('whatsapp_aniversario_ultimo_dia', '');
INSERT OR IGNORE INTO app_meta (chave, valor) VALUES ('whatsapp_hora_aniversario', '9');
