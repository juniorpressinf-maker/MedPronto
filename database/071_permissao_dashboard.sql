-- Dashboard vira permissão do usuário (09/12/2026).
-- Médico temporário/plantonista pode ficar sem o Dashboard: abre direto na Sala de espera.
-- Todos os usuários que já existem continuam vendo (ninguém perde nada na atualização).
INSERT OR IGNORE INTO usuario_permissoes (usuario_id, modulo, permitido)
SELECT u.id, 'dashboard', 1
  FROM usuarios u;
