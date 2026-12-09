-- Backup separado em duas permissões (09/12/2026):
--   backup           = fazer backup, ver a lista, configurar o automático (secretária passa a ter)
--   backup_restaurar = restaurar (substitui TODOS os dados) — só admin por padrão.
-- Quem já tinha "backup" liberado à mão continua podendo restaurar (ninguém perde nada).
INSERT OR IGNORE INTO usuario_permissoes (usuario_id, modulo, permitido)
SELECT usuario_id, 'backup_restaurar', 1
  FROM usuario_permissoes
 WHERE modulo = 'backup' AND permitido = 1;
