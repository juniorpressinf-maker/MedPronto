import { RefreshCw, Search, Shield } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { DataIsoInput } from "../components/DataIsoInput";
import { PageHeader } from "../components/PageHeader";
import { ApiError, api, type AuditoriaItem, type FiltroAuditoria } from "../lib/api";
import { formatBRL } from "../lib/cobrancaFormat";
import { useMessageBox } from "../lib/messageBoxContext";
import { SortableTh, useTableSort } from "../lib/useTableSort";

const POR_PAGINA = 200;

function hojeIso(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** Nomes amigáveis dos campos no antes → depois. */
const NOMES_CAMPO: Record<string, string> = {
  data: "Data",
  hora: "Hora",
  hora_inicio: "Hora",
  status: "Situação",
  observacao: "Observação",
  observacoes: "Observações",
  medico_id: "Médico (id)",
  paciente_id: "Paciente (id)",
  convenio_id: "Convênio (id)",
  procedimento_id: "Procedimento (id)",
  agendamento_id: "Agendamento (id)",
  nome: "Nome",
  nome_mae: "Nome da mãe",
  cpf: "CPF",
  crm: "CRM",
  telefone: "Telefone",
  celular: "Celular",
  email: "E-mail",
  endereco: "Endereço",
  data_nascimento: "Nascimento",
  ativo: "Ativo",
  perfil: "Perfil",
  login: "Usuário de acesso",
  permissoes: "Permissões",
  procedimentos: "Procedimentos",
  motivo: "Motivo",
  motivo_desconto: "Motivo do desconto",
  motivo_retificacao: "Motivo da retificação",
  forma: "Forma",
  vencimento: "Vencimento",
  descricao: "Descrição",
  conclusao: "Conclusão (ASO)",
  finalizado_em: "Finalizado em",
  fechada_em: "Fechada em",
  reaberta_em: "Reaberta em",
  glosa_motivo: "Motivo da glosa",
  impressao_timbrado: "Papel timbrado",
  timbrado_topo_mm: "Topo (mm)",
  timbrado_rodape_mm: "Rodapé (mm)",
};

function nomeCampo(k: string): string {
  if (NOMES_CAMPO[k]) return NOMES_CAMPO[k];
  const t = k.replace(/_centavos$/, "").replace(/_/g, " ");
  return t.charAt(0).toUpperCase() + t.slice(1);
}

function valorCampo(k: string, v: unknown): string {
  if (v === null || v === undefined || v === "") return "—";
  if (k.endsWith("_centavos") && typeof v === "number") return formatBRL(v);
  if (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v)) return v.split("-").reverse().join("/");
  if (typeof v === "object") return JSON.stringify(v);
  return String(v);
}

function dataHora(s: string): string {
  const [d, h] = s.split(" ");
  return `${(d ?? "").split("-").reverse().join("/")} ${(h ?? "").slice(0, 5)}`;
}

function resumoMudanca(i: AuditoriaItem): string {
  const campos = Object.keys(i.depois ?? i.antes ?? {});
  if (i.antes && i.depois) return campos.map(nomeCampo).join(", ");
  if (i.depois && !i.antes) return "registro novo";
  if (i.antes && !i.depois) return "registro removido";
  return i.detalhe ?? "";
}

/** Auditoria completa (molde CliniCar): quem fez o quê, quando, em qual paciente — com antes → depois. */
export function AuditoriaPage() {
  const msg = useMessageBox();
  const [params] = useSearchParams();
  const pacienteParam = Number(params.get("paciente_id")) || undefined;
  const [filtro, setFiltro] = useState<FiltroAuditoria>({
    de: pacienteParam ? undefined : hojeIso(),
    ate: pacienteParam ? undefined : hojeIso(),
    paciente_id: pacienteParam,
  });
  const [busca, setBusca] = useState("");
  const [itens, setItens] = useState<AuditoriaItem[]>([]);
  const [total, setTotal] = useState(0);
  const [pagina, setPagina] = useState(0);
  const [opcoes, setOpcoes] = useState<Awaited<ReturnType<typeof api.auditoriaOpcoes>> | null>(null);
  const [loading, setLoading] = useState(true);
  const [aberto, setAberto] = useState<AuditoriaItem | null>(null);

  useEffect(() => {
    api.auditoriaOpcoes().then(setOpcoes).catch(() => setOpcoes(null));
  }, []);

  const carregar = useCallback(
    async (pag = 0) => {
      setLoading(true);
      try {
        const r = await api.auditoriaList({
          ...filtro,
          q: busca.trim() || undefined,
          limit: POR_PAGINA,
          offset: pag * POR_PAGINA,
        });
        setItens(r.itens);
        setTotal(r.total);
        setPagina(pag);
      } catch (e) {
        void msg.error(e instanceof ApiError ? e.message : "Erro ao carregar auditoria");
      } finally {
        setLoading(false);
      }
    },
    // busca entra só ao confirmar (Enter / Filtrar)
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [filtro, msg],
  );

  useEffect(() => {
    void carregar(0);
  }, [carregar]);

  const muda = (p: Partial<FiltroAuditoria>) => setFiltro((f) => ({ ...f, ...p }));
  const paginas = Math.max(1, Math.ceil(total / POR_PAGINA));
  const nomePaciente = filtro.paciente_id
    ? itens.find((i) => i.paciente_id === filtro.paciente_id)?.paciente_nome
    : null;

  const comparators = useMemo(
    () => ({
      created_at: (a: AuditoriaItem, b: AuditoriaItem) =>
        b.created_at.localeCompare(a.created_at) || b.id - a.id,
      acao: (a: AuditoriaItem, b: AuditoriaItem) =>
        a.acao_rotulo.localeCompare(b.acao_rotulo, "pt-BR") || b.id - a.id,
      usuario_nome: (a: AuditoriaItem, b: AuditoriaItem) =>
        (a.usuario_nome ?? "").localeCompare(b.usuario_nome ?? "", "pt-BR") || b.id - a.id,
      paciente_nome: (a: AuditoriaItem, b: AuditoriaItem) =>
        (a.paciente_nome ?? "").localeCompare(b.paciente_nome ?? "", "pt-BR") || b.id - a.id,
    }),
    [],
  );
  const { sortCol, sortDir, sortedRows, toggleSort } = useTableSort(itens, comparators);

  return (
    <div className="page-stack flex-1 min-h-0 overflow-hidden">
      <PageHeader
        title="Auditoria"
        subtitle="Tudo o que foi feito no sistema: quem, quando, em qual paciente e o que mudou (antes → depois)"
        actions={
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => void carregar(pagina)}
            disabled={loading}
          >
            <RefreshCw className="h-4 w-4" />
            Atualizar
          </button>
        }
      />
      <div className="page-stack flex-1 min-h-0 overflow-hidden px-4 pb-4">
        <div className="est-card est-card--page flex flex-col min-h-0 overflow-hidden flex-1">
          <div className="toolbar toolbar--cadastro px-4 py-3 border-b border-[var(--border)] flex flex-wrap gap-3 items-end">
            <label className="toolbar-search flex-1 min-w-[12rem]">
              <Search className="h-4 w-4 shrink-0 opacity-60" />
              <input
                className="legacy-input w-full"
                placeholder="Buscar usuário, paciente, ação ou valor — Enter"
                value={busca}
                onChange={(e) => setBusca(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void carregar(0);
                }}
              />
            </label>
            <label className="block space-y-1">
              <span className="text-xs font-medium text-[var(--muted)]">De</span>
              <DataIsoInput allowEmpty value={filtro.de ?? ""} onValueChange={(v) => muda({ de: v || undefined })} />
            </label>
            <label className="block space-y-1">
              <span className="text-xs font-medium text-[var(--muted)]">Até</span>
              <DataIsoInput allowEmpty value={filtro.ate ?? ""} onValueChange={(v) => muda({ ate: v || undefined })} />
            </label>
            <label className="block space-y-1 min-w-[10rem]">
              <span className="text-xs font-medium text-[var(--muted)]">Usuário</span>
              <select
                className="legacy-input w-full"
                value={filtro.usuario_id ?? ""}
                onChange={(e) => muda({ usuario_id: Number(e.target.value) || undefined })}
              >
                <option value="">Todos</option>
                {opcoes?.usuarios.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.nome}
                  </option>
                ))}
              </select>
            </label>
            <label className="block space-y-1 min-w-[12rem]">
              <span className="text-xs font-medium text-[var(--muted)]">Ação</span>
              <select
                className="legacy-input w-full"
                value={filtro.acao ?? ""}
                onChange={(e) => muda({ acao: e.target.value || undefined })}
              >
                <option value="">Todas</option>
                {opcoes?.acoes.map((a) => (
                  <option key={a.acao} value={a.acao}>
                    {a.rotulo} ({a.n})
                  </option>
                ))}
              </select>
            </label>
            <label className="block space-y-1 min-w-[11rem]">
              <span className="text-xs font-medium text-[var(--muted)]">Tipo</span>
              <select
                className="legacy-input w-full"
                value={filtro.tipo ?? ""}
                onChange={(e) => muda({ tipo: (e.target.value || undefined) as FiltroAuditoria["tipo"] })}
              >
                <option value="">Alterações e acessos</option>
                <option value="alteracao">Só alterações</option>
                <option value="acesso">Só acessos (leituras, login)</option>
              </select>
            </label>
            {filtro.paciente_id ? (
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => muda({ paciente_id: undefined })}>
                Paciente: {nomePaciente ?? `#${filtro.paciente_id}`} ✕
              </button>
            ) : null}
            <button type="button" className="btn btn-primary btn-sm" onClick={() => void carregar(0)}>
              Filtrar
            </button>
          </div>
          <div className="est-card--page__area scroll-interno min-h-0 flex-1">
            <div className="dup-table-wrap">
              <div className="data-table-scroll">
                <table className="data-table w-full">
                  <thead>
                    <tr>
                      <SortableTh label="Data/hora" col="created_at" sortCol={sortCol} sortDir={sortDir} onSort={toggleSort} />
                      <SortableTh label="Usuário" col="usuario_nome" sortCol={sortCol} sortDir={sortDir} onSort={toggleSort} />
                      <SortableTh label="Ação" col="acao" sortCol={sortCol} sortDir={sortDir} onSort={toggleSort} />
                      <SortableTh label="Paciente" col="paciente_nome" sortCol={sortCol} sortDir={sortDir} onSort={toggleSort} />
                      <th>O que mudou</th>
                      <th>Computador (IP)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {loading ? (
                      <tr>
                        <td colSpan={6} className="text-center py-8 text-[var(--muted)]">
                          Carregando…
                        </td>
                      </tr>
                    ) : sortedRows.length === 0 ? (
                      <tr>
                        <td colSpan={6} className="text-center py-8 text-[var(--muted)]">
                          Nada registrado com esses filtros.
                        </td>
                      </tr>
                    ) : (
                      sortedRows.map((row) => (
                        <tr
                          key={`${row.fonte}-${row.id}`}
                          className="cursor-pointer"
                          title="Clique para ver o antes → depois"
                          onClick={() => setAberto(row)}
                        >
                          <td className="whitespace-nowrap">{dataHora(row.created_at)}</td>
                          <td>{row.usuario_nome ?? (row.fonte === "acesso" ? "—" : "Sistema")}</td>
                          <td className={row.fonte === "acesso" ? "text-[var(--muted)]" : undefined}>
                            {row.acao_rotulo}
                          </td>
                          <td>
                            {row.paciente_id ? (
                              <button
                                type="button"
                                className="text-blue-700 underline"
                                title="Ver só este paciente"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  muda({ paciente_id: row.paciente_id ?? undefined, de: undefined, ate: undefined });
                                }}
                              >
                                {row.paciente_nome}
                              </button>
                            ) : (
                              "—"
                            )}
                          </td>
                          <td className="max-w-xs truncate" title={resumoMudanca(row)}>
                            {resumoMudanca(row) || "—"}
                          </td>
                          <td className="whitespace-nowrap text-sm">{row.ip ?? ""}</td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
          <div className="px-4 py-2 border-t border-[var(--border)] text-sm text-[var(--muted)] flex items-center gap-2 flex-wrap">
            <Shield className="h-4 w-4 shrink-0" />
            {total} registro{total === 1 ? "" : "s"}
            {paginas > 1 ? ` — página ${pagina + 1} de ${paginas}` : ""}
            {paginas > 1 ? (
              <>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  disabled={pagina === 0 || loading}
                  onClick={() => void carregar(pagina - 1)}
                >
                  ‹ Anterior
                </button>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  disabled={pagina + 1 >= paginas || loading}
                  onClick={() => void carregar(pagina + 1)}
                >
                  Próxima ›
                </button>
              </>
            ) : null}
          </div>
        </div>
      </div>

      {aberto ? <DetalheAuditoria item={aberto} onClose={() => setAberto(null)} /> : null}
    </div>
  );
}

function DetalheAuditoria({ item, onClose }: { item: AuditoriaItem; onClose: () => void }) {
  const campos = Array.from(new Set([...Object.keys(item.antes ?? {}), ...Object.keys(item.depois ?? {})]));
  return (
    <div className="modal-overlay" role="presentation" onClick={onClose}>
      <div
        className="modal panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="aud-titulo"
        style={{ maxWidth: 760, width: "100%" }}
        onClick={(e) => e.stopPropagation()}
      >
        <h2 id="aud-titulo" className="modal__title m-0">
          {item.acao_rotulo}
        </h2>
        <p className="mb-3 text-sm">
          {dataHora(item.created_at)} · {item.usuario_nome ?? "—"}
          {item.paciente_nome ? ` · Paciente: ${item.paciente_nome}` : ""}
          {item.ip ? ` · IP ${item.ip}` : ""}
        </p>
        {campos.length ? (
          <div className="dup-table-wrap">
            <table className="data-table data-table--compact w-full text-sm">
              <thead>
                <tr>
                  <th className="text-left">Campo</th>
                  {item.antes ? <th className="text-left">Antes</th> : null}
                  {item.depois ? <th className="text-left">Depois</th> : null}
                </tr>
              </thead>
              <tbody>
                {campos.map((k) => (
                  <tr key={k}>
                    <td className="pr-3 align-top font-semibold">{nomeCampo(k)}</td>
                    {item.antes ? <td className="pr-3 align-top text-red-700">{valorCampo(k, item.antes[k])}</td> : null}
                    {item.depois ? <td className="align-top text-green-700">{valorCampo(k, item.depois[k])}</td> : null}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
        {item.detalhe ? (
          <pre className="mt-3 whitespace-pre-wrap break-words rounded bg-slate-50 p-2 text-xs">{item.detalhe}</pre>
        ) : null}
        {!campos.length && !item.detalhe ? <p className="text-sm">Sem detalhes adicionais.</p> : null}
        <div className="modal__actions mt-4">
          <button type="button" className="btn btn-primary" onClick={onClose}>
            Fechar
          </button>
        </div>
      </div>
    </div>
  );
}
