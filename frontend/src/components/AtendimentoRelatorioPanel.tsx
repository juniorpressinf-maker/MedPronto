import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, ChevronUp, Plus, Save, Trash2 } from "lucide-react";
import { AtendimentoCardTitulo } from "./AtendimentoCardTitulo";
import { AtendimentoHistoricoPanel } from "./AtendimentoHistoricoPanel";
import { CidAutocomplete } from "./CidAutocomplete";
import { EditorTextoFormatado } from "./EditorTextoFormatado";
import { FormActions } from "./FormActions";
import {
  ApiError,
  api,
  type RelatorioModelo,
  type RelatorioResposta,
} from "../lib/api";
import { idadeAnosMeses } from "../lib/idade";
import { useAutoSalvar } from "../lib/useAutoSalvar";
import { useMessageBox } from "../lib/messageBoxContext";

/**
 * Relatório / laudo do atendimento (igual ao "Encaminhamentos / Outros documentos" de outros
 * sistemas): título + texto formatado + CID. No topo, nome e nascimento do paciente; embaixo,
 * o prontuário do paciente para o médico conferir o que precisa colocar no laudo.
 * Um atendimento pode ter vários ("Novo relatório"); cada um imprime sozinho.
 */

const TITULO_PADRAO = "RELATÓRIO MÉDICO";

/** Abas dos relatórios do atendimento: o mesmo estilo das abas do sistema, só menores. */
const ABA_RELATORIO = { minHeight: "2.25rem", padding: "0.35rem 1rem", fontSize: "0.95rem" } as const;

type Form = { titulo: string; texto_html: string; cid_codigo: string; cid_descricao: string };

const VAZIO = (): Form => ({ titulo: TITULO_PADRAO, texto_html: "", cid_codigo: "", cid_descricao: "" });

function snapshot(f: Form): string {
  return JSON.stringify({
    t: f.titulo.trim(),
    h: f.texto_html.trim(),
    c: f.cid_codigo.trim(),
    d: f.cid_descricao.trim(),
  });
}

/** Editor vazio deixa "<p></p>": não conta como texto. */
function temTexto(html: string): boolean {
  return html.replace(/<[^>]*>/g, "").replace(/&nbsp;/g, " ").trim().length > 0;
}

function formatarNasc(iso: string | null | undefined): string {
  if (!iso) return "—";
  const [y, m, d] = iso.slice(0, 10).split("-");
  return y && m && d ? `${d}/${m}/${y}` : iso;
}

type Props = {
  prontuarioId: number;
  pacienteId: number;
  pacienteNome: string;
  pacienteNasc?: string | null;
  dataAtendimento?: string | null;
  somenteLeitura?: boolean;
  /** Mostra o prontuário do paciente embaixo (precisa do módulo de prontuário). */
  podeVerProntuario: boolean;
  onConsultaEncerrada?: () => void;
  /** Salvou: o atendimento atualiza a marcação do botão "Relatório". */
  onMudou?: () => void;
  onVoltar: () => void;
};

export function AtendimentoRelatorioPanel({
  prontuarioId,
  pacienteId,
  pacienteNome,
  pacienteNasc,
  dataAtendimento,
  somenteLeitura = false,
  podeVerProntuario,
  onConsultaEncerrada,
  onMudou,
  onVoltar,
}: Props) {
  const msg = useMessageBox();
  const [form, setForm] = useState<Form>(VAZIO);
  const [baseline, setBaseline] = useState(() => snapshot(VAZIO()));
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [relatorioId, setRelatorioIdState] = useState<number | null>(null);
  const relatorioIdRef = useRef<number | null>(null);
  const setRelatorioId = (id: number | null) => {
    relatorioIdRef.current = id;
    setRelatorioIdState(id);
  };
  const [relatorios, setRelatorios] = useState<RelatorioResposta["relatorios"]>([]);
  const [modelos, setModelos] = useState<RelatorioModelo[]>([]);
  const [mostrarProntuario, setMostrarProntuario] = useState(true);
  /** Um salvamento por vez: evita criar dois relatórios novos (automático + imprimir juntos). */
  const filaSalvar = useRef<Promise<unknown>>(Promise.resolve());

  const mostrar = (r: RelatorioResposta) => {
    const f: Form = r.relatorio
      ? {
          titulo: r.relatorio.titulo || TITULO_PADRAO,
          texto_html: r.relatorio.texto_html ?? "",
          cid_codigo: r.relatorio.cid_codigo ?? "",
          cid_descricao: r.relatorio.cid_descricao ?? "",
        }
      : VAZIO();
    setForm(f);
    setBaseline(snapshot(f));
    setSaved(Boolean(r.relatorio?.id));
    setRelatorioId(r.relatorio?.id ?? null);
    setRelatorios(r.relatorios ?? []);
  };

  const carregarModelos = async () => {
    try {
      setModelos((await api.relatorioModelos(prontuarioId)).modelos);
    } catch {
      setModelos([]);
    }
  };

  useEffect(() => {
    let vivo = true;
    const v = VAZIO();
    setForm(v);
    setBaseline(snapshot(v));
    setRelatorioId(null);
    setRelatorios([]);
    void (async () => {
      try {
        const r = await api.relatorioGet(prontuarioId);
        if (vivo) mostrar(r);
      } catch (e) {
        if (vivo) void msg.error(e instanceof ApiError ? e.message : "Erro ao carregar o relatório");
      }
    })();
    if (!somenteLeitura) void carregarModelos();
    return () => {
      vivo = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prontuarioId, msg, somenteLeitura]);

  const dirty = useMemo(() => snapshot(form) !== baseline, [form, baseline]);

  const salvar = (silencioso = false): Promise<boolean> => {
    const p = filaSalvar.current.then(() => salvarAgora(silencioso));
    filaSalvar.current = p.catch(() => undefined);
    return p;
  };

  const salvarAgora = async (silencioso = false): Promise<boolean> => {
    if (somenteLeitura) return false;
    if (!temTexto(form.texto_html)) {
      if (!silencioso) void msg.warning("Escreva o texto do relatório.");
      return false;
    }
    if (!silencioso) setSaving(true);
    try {
      const idAtual = relatorioIdRef.current;
      const r = await api.relatorioSave(prontuarioId, {
        titulo: form.titulo,
        texto_html: form.texto_html,
        cid_codigo: form.cid_codigo || null,
        cid_descricao: form.cid_descricao || null,
        relatorio_id: idAtual,
        novo: idAtual == null,
      });
      // Relatório novo: daqui em diante grava sempre nele.
      setRelatorioId(r.relatorio?.id ?? null);
      setRelatorios(r.relatorios ?? []);
      setBaseline(snapshot(form));
      setSaved(true);
      onMudou?.();
      if (!silencioso) void msg.success("Relatório salvo");
      return true;
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) {
        if (!silencioso) void msg.warning(e.message);
        onConsultaEncerrada?.();
        return false;
      }
      if (!silencioso) void msg.error(e instanceof ApiError ? e.message : "Erro ao salvar");
      return false;
    } finally {
      setSaving(false);
    }
  };

  // Salva sozinho (1,5 s após digitar e ao sair); o botão Salvar vira indicador.
  const indicadorSalvo = useAutoSalvar({
    chave: snapshot(form),
    dirty,
    desligado: somenteLeitura,
    salvar,
  });

  const imprimir = async () => {
    try {
      // Com alteração não salva: salva antes (o PDF sai do que está gravado). Só ESTE relatório.
      if (dirty || relatorioIdRef.current == null) {
        if (!(await salvar())) return;
      }
      await api.relatorioImprimir(prontuarioId, relatorioIdRef.current);
    } catch (e) {
      void msg.error(e instanceof ApiError ? e.message : "Erro ao gerar PDF");
    }
  };

  const guardarAntesDeTrocar = async (): Promise<boolean> => {
    if (!dirty || !temTexto(form.texto_html)) return true;
    return salvar();
  };

  const novoRelatorio = async () => {
    if (!(await guardarAntesDeTrocar())) return;
    const v = VAZIO();
    setForm(v);
    setBaseline(snapshot(v));
    setSaved(false);
    setRelatorioId(null);
  };

  /** Excluir o relatório aberto (só com a consulta aberta; o servidor confere). */
  const excluirRelatorio = async () => {
    const id = relatorioIdRef.current;
    if (id == null) return;
    const ok = await msg.confirm({
      title: "Excluir relatório",
      message: "Excluir este relatório?",
      confirmLabel: "Excluir",
    });
    if (!ok) return;
    try {
      await filaSalvar.current;
      mostrar(await api.relatorioExcluir(prontuarioId, id));
      onMudou?.();
    } catch (e) {
      void msg.error(e instanceof ApiError ? e.message : "Erro ao excluir o relatório");
    }
  };

  const abrirRelatorio = async (id: number) => {
    if (id === relatorioIdRef.current) return;
    if (!(await guardarAntesDeTrocar())) return;
    try {
      mostrar(await api.relatorioGet(prontuarioId, id));
    } catch (e) {
      void msg.error(e instanceof ApiError ? e.message : "Erro ao abrir o relatório");
    }
  };

  const aplicarModelo = async (id: number) => {
    const m = modelos.find((x) => x.id === id);
    if (!m) return;
    if (temTexto(form.texto_html)) {
      const ok = await msg.confirm({
        title: "Aplicar modelo",
        message: `Trocar o texto atual pelo modelo "${m.nome}"?`,
        confirmLabel: "Trocar",
      });
      if (!ok) return;
    }
    setForm({ ...form, titulo: m.titulo || TITULO_PADRAO, texto_html: m.texto_html });
  };

  const salvarComoModelo = async () => {
    if (!temTexto(form.texto_html)) {
      void msg.warning("Escreva o texto antes de salvar como modelo.");
      return;
    }
    const nome = await msg.prompt({
      title: "Salvar como modelo",
      message: "O modelo fica disponível para todos os médicos. Mesmo nome substitui o modelo antigo.",
      inputLabel: "Nome do modelo",
      placeholder: "Ex.: Relatório escolar",
      minLength: 2,
      maxLength: 80,
    });
    if (!nome?.trim()) return;
    try {
      const r = await api.relatorioModeloSalvar(prontuarioId, {
        nome: nome.trim(),
        titulo: form.titulo,
        texto_html: form.texto_html,
      });
      void msg.success(r.atualizado ? "Modelo atualizado" : "Modelo salvo");
      void carregarModelos();
    } catch (e) {
      void msg.error(e instanceof ApiError ? e.message : "Erro ao salvar o modelo");
    }
  };

  const excluirModelo = async (id: number) => {
    const m = modelos.find((x) => x.id === id);
    if (!m) return;
    const ok = await msg.confirm({
      title: "Excluir modelo",
      message: `Excluir o modelo "${m.nome}"? Os relatórios já feitos não mudam.`,
      confirmLabel: "Excluir",
    });
    if (!ok) return;
    try {
      await api.relatorioModeloExcluir(prontuarioId, id);
      void carregarModelos();
    } catch (e) {
      void msg.error(e instanceof ApiError ? e.message : "Erro ao excluir o modelo");
    }
  };

  const [modeloSel, setModeloSel] = useState<number | "">("");
  const idade = idadeAnosMeses(pacienteNasc ?? null, dataAtendimento ?? null);

  return (
    <div className="prontuario-secao space-y-4">
      <AtendimentoCardTitulo titulo="Relatório / laudo" pacienteNome="" />

      {/* Identificação do paciente no topo (o que vai no laudo). */}
      <div className="relatorio-paciente">
        <div>
          <span className="relatorio-paciente__rotulo">Paciente</span>
          <strong className="relatorio-paciente__nome">{pacienteNome || "—"}</strong>
        </div>
        <div>
          <span className="relatorio-paciente__rotulo">Nascimento</span>
          <strong>
            {formatarNasc(pacienteNasc)}
            {pacienteNasc && idade ? <small> ({idade})</small> : null}
          </strong>
        </div>
      </div>

      {relatorios.length > 1 || (relatorios.length === 1 && relatorioId == null) || (!somenteLeitura && relatorioId != null) ? (
        <nav
          className="cc-abas flex-wrap items-center"
          style={{ gap: "0.5rem" }}
          aria-label="Relatórios deste atendimento"
        >
          {relatorios.map((r, i) => (
            <button
              key={r.id}
              type="button"
              className={`cc-aba${r.id === relatorioId ? " cc-aba--ativa" : ""}`}
              style={ABA_RELATORIO}
              title={r.titulo}
              onClick={() => void abrirRelatorio(r.id)}
            >
              Relatório {i + 1}
            </button>
          ))}
          {relatorioId == null && relatorios.length > 0 ? (
            <span className="cc-aba cc-aba--ativa" style={ABA_RELATORIO}>
              Relatório {relatorios.length + 1} (novo)
            </span>
          ) : null}
          {!somenteLeitura && relatorioId != null ? (
            <button
              type="button"
              className="btn btn-secondary btn-sm ml-auto"
              title="Abre um relatório em branco. O atual fica guardado e imprime sozinho."
              onClick={() => void novoRelatorio()}
            >
              <Plus className="h-4 w-4" /> Novo relatório
            </button>
          ) : null}
          {!somenteLeitura && relatorioId != null ? (
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              title="Excluir este relatório"
              aria-label="Excluir este relatório"
              onClick={() => void excluirRelatorio()}
            >
              <Trash2 className="h-4 w-4" />
            </button>
          ) : null}
        </nav>
      ) : null}

      <div className="relatorio-cabecalho">
        <label className="relatorio-cabecalho__titulo">
          <span className="text-sm font-medium">Título do documento</span>
          <input
            className="legacy-input w-full"
            data-foco-inicial=""
            value={form.titulo}
            readOnly={somenteLeitura}
            maxLength={120}
            placeholder={TITULO_PADRAO}
            onChange={(e) => setForm({ ...form, titulo: e.target.value })}
          />
        </label>
        {!somenteLeitura ? (
          <div className="relatorio-cabecalho__modelos">
            <select
              className="legacy-input"
              value={modeloSel}
              aria-label="Aplicar modelo"
              onChange={(e) => {
                const id = e.target.value ? Number(e.target.value) : "";
                setModeloSel(id);
                if (id) void aplicarModelo(id).finally(() => setModeloSel(""));
              }}
            >
              <option value="">Aplicar modelo…</option>
              {modelos.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.nome}
                </option>
              ))}
            </select>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => void salvarComoModelo()}>
              <Save className="h-4 w-4" /> Salvar como modelo
            </button>
            {modelos.length ? (
              <details className="relatorio-modelos-excluir">
                <summary className="btn btn-secondary btn-sm" title="Excluir modelos">
                  <Trash2 className="h-4 w-4" />
                </summary>
                <ul>
                  {modelos.map((m) => (
                    <li key={m.id}>
                      <button type="button" onClick={() => void excluirModelo(m.id)}>
                        Excluir “{m.nome}”
                      </button>
                    </li>
                  ))}
                </ul>
              </details>
            ) : null}
          </div>
        ) : null}
      </div>

      <EditorTextoFormatado
        valor={form.texto_html}
        onChange={(html) => setForm((f) => ({ ...f, texto_html: html }))}
        readOnly={somenteLeitura}
        placeholder="Escreva o relatório ou aplique um modelo…"
      />

      <CidAutocomplete
        codigo={form.cid_codigo}
        descricao={form.cid_descricao}
        disabled={somenteLeitura}
        onChange={(codigo, descricao) => setForm({ ...form, cid_codigo: codigo, cid_descricao: descricao })}
      />

      <FormActions
        saving={saving}
        dirty={dirty}
        saved={saved}
        saveLabel="Salvar relatório"
        onSave={() => void salvar()}
        indicador={indicadorSalvo}
        onBack={onVoltar}
        backLabel="Voltar ao prontuário"
        somenteLeitura={somenteLeitura}
      >
        <button type="button" className="btn btn-primary" onClick={() => void imprimir()}>
          Imprimir PDF
        </button>
      </FormActions>

      {/* Prontuário embaixo: o médico confere o que precisa entrar no laudo sem sair daqui. */}
      {podeVerProntuario ? (
        <section className="relatorio-prontuario">
          <button
            type="button"
            className="relatorio-prontuario__barra"
            aria-expanded={mostrarProntuario}
            onClick={() => setMostrarProntuario((v) => !v)}
          >
            {mostrarProntuario ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
            Prontuário do paciente (para consulta)
          </button>
          {mostrarProntuario ? (
            <AtendimentoHistoricoPanel
              pacienteId={pacienteId}
              pacienteNome={pacienteNome}
              prontuarioAtualId={0}
              podeRetificar={false}
              ocultarCabecalho
            />
          ) : null}
        </section>
      ) : null}
    </div>
  );
}
