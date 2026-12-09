import { Navigate } from "react-router-dom";
import { navigation, type NavItem } from "../config/navigation";
import { useAuth } from "../lib/authContext";
import { filtrarNavegacao, temModulo } from "../lib/permissoes";
import { DashboardPage } from "./DashboardPage";

/** Primeira tela do menu que o usuário pode abrir (fora o Dashboard). */
function primeiraRota(itens: NavItem[]): string | null {
  for (const item of itens) {
    if (item.path && item.path !== "/") return item.path;
    if (item.children?.length) {
      const r = primeiraRota(item.children);
      if (r) return r;
    }
  }
  return null;
}

/**
 * Tela inicial ("/"). Com permissão de Dashboard, mostra o Dashboard; sem (ex.: médico
 * temporário), vai direto para a primeira tela liberada do menu — normalmente a Sala de espera.
 */
export function InicioPage() {
  const { permissoes } = useAuth();
  if (temModulo(permissoes, "dashboard")) return <DashboardPage />;
  const destino = primeiraRota(filtrarNavegacao(navigation, permissoes));
  if (destino) return <Navigate to={destino} replace />;
  return (
    <div className="p-6 text-[var(--muted)]">
      Seu usuário ainda não tem telas liberadas. Peça ao administrador para ajustar em
      Configurações › Usuários.
    </div>
  );
}
