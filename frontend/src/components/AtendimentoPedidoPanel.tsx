import { useEffect, useMemo, useRef, useState } from "react";
import { CidAutocomplete } from "./CidAutocomplete";
import { DocAcoes } from "./DocAcoes";
import { NomeAutocomplete } from "./NomeAutocomplete";
import { Plus, Trash2 } from "lucide-react";
import {
  ApiError,
  api,
  type PedidoExame,
  type PedidoExameResposta,
  type PedidoExameResumo,
} from "../lib/api";
import { upperPrompt } from "../lib/upperPrompt";
import {
  CATEGORIA_EXAME_LABEL,
  categoriaExame,
  chaveExame,
  separarPedido,
  type CategoriaExame,
} from "../lib/classificacaoDocs";
import { useAutoSalvar } from "../lib/useAutoSalvar";
import { useMessageBox } from "../lib/messageBoxContext";

type Props = {
  prontuarioId: number;
  pacienteNome: string;
  somenteLeitura?: boolean;
  onConsultaEncerrada?: () => void;
  /** Salvou: o atendimento atualiza a marcação do botão "Pedido exame". */
  onMudou?: () => void;
  onVoltar: () => void;
};

const VAZIO = (): PedidoExame => ({
  exames_solicitados: "",
  observacoes: "",
  observacoes_imagem: "",
  cid_codigo: "",
  cid_descricao: "",
});

/** Abas dos pedidos do atendimento: o mesmo estilo das abas do sistema, só menores. */
const ABA_PEDIDO = { minHeight: "2.25rem", padding: "0.35rem 1rem", fontSize: "0.95rem" } as const;

/** Linhas em branco não contam como alteração. */
const snapshot = (f: PedidoExame) =>
  JSON.stringify([
    f.exames_solicitados.split("\n").map((l) => l.trim()).filter(Boolean).join("\n"),
    f.observacoes ?? "",
    f.observacoes_imagem ?? "",
    f.cid_codigo ?? "",
  ]);

/** O que vai para o servidor: um exame por linha, sem linhas vazias. */
const paraSalvar = (f: PedidoExame): PedidoExame => ({
  ...f,
  exames_solicitados: f.exames_solicitados
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .join("\n"),
});

/** Pedido de exames (igual ao Clinicar): um exame por linha numerada, busca automática (TUSS), CID. */
export function AtendimentoPedidoPanel({
  prontuarioId,
  pacienteNome,
  somenteLeitura = false,
  onConsultaEncerrada,
  onMudou,
  onVoltar,
}: Props) {
  const msg = useMessageBox();
  const [form, setForm] = useState<PedidoExame>(VAZIO);
  const [linhas, setLinhas] = useState<string[]>([""]);
  const [baseline, setBaseline] = useState("");
  const [saving, setSaving] = useState(false);
  const listaRef = useRef<HTMLDivElement>(null);
  /** Categoria corrigida pelo médico (lab / imagem), por exame. */
  const [correcoes, setCorrecoes] = useState<Record<string, CategoriaExame>>({});
  const focoApos = useRef<number | null>(null);
  /**
   * Pedido da tela. O atendimento pode ter vários ("Novo pedido" depois de imprimir):
   * cada um imprime só os seus exames. null = pedido novo ainda não gravado.
   */
  const [pedidoId, setPedidoIdState] = useState<number | null>(null);
  const pedidoIdRef = useRef<number | null>(null);
  const setPedidoId = (id: number | null) => {
    pedidoIdRef.current = id;
    setPedidoIdState(id);
  };
  const [pedidos, setPedidos] = useState<PedidoExameResumo[]>([]);
  /** Um salvamento por vez: evita criar dois pedidos novos (automático + imprimir juntos). */
  const filaSalvar = useRef<Promise<unknown>>(Promise.resolve());

  const focarLinha = (i: number) =>
    requestAnimationFrame(() => {
      const el = listaRef.current?.querySelectorAll<HTMLInputElement>(".pedido__input")[i];
      el?.focus();
      el?.select();
    });

  useEffect(() => {
    if (focoApos.current == null) return;
    const i = focoApos.current;
    focoApos.current = null;
    focarLinha(i);
  }, [linhas]);

  useEffect(() => {
    api
      .pedidoExameCategorias(prontuarioId)
      .then((r) => setCorrecoes(r.correcoes))
      .catch(() => undefined);
  }, [prontuarioId]);

  /** Troca laboratório ⇄ imagem do exame: vale para este pedido e os próximos. */
  const trocarCategoria = async (nome: string) => {
    const nova: CategoriaExame = categoriaExame(nome, correcoes) === "lab" ? "imagem" : "lab";
    setCorrecoes((c) => ({ ...c, [chaveExame(nome)]: nova }));
    try {
      const r = await api.pedidoExameCategoriaSalvar(prontuarioId, nome, nova);
      setCorrecoes(r.correcoes);
    } catch (e) {
      void msg.error(e instanceof ApiError ? e.message : "Erro ao trocar a categoria");
    }
  };

  const folhas = useMemo(
    () => separarPedido(linhas.map((l) => l.trim()).filter(Boolean), correcoes),
    [linhas, correcoes],
  );

  /** Põe na tela o pedido que veio do servidor. */
  const mostrarPedido = (r: PedidoExameResposta) => {
    const p = r.pedido ?? VAZIO();
    setForm(p);
    // sempre uma linha em branco no fim para o próximo exame
    setLinhas(p.exames_solicitados ? [...p.exames_solicitados.split(/\r?\n/), ""] : [""]);
    setBaseline(snapshot(p));
    setPedidoId(r.pedido?.id ?? null);
    setPedidos(r.pedidos ?? []);
  };

  useEffect(() => {
    let vivo = true;
    setForm(VAZIO());
    setLinhas([""]);
    setBaseline("");
    setPedidoId(null);
    setPedidos([]);
    void (async () => {
      try {
        const r = await api.pedidoExameGet(prontuarioId);
        if (!vivo) return;
        mostrarPedido(r);
        focarLinha(0);
      } catch (e) {
        if (vivo) void msg.error(e instanceof ApiError ? e.message : "Erro ao carregar o pedido");
      }
    })();
    return () => {
      vivo = false;
    };
  }, [prontuarioId, msg]);

  const atualizarLinhas = (novas: string[]) => {
    if (somenteLeitura) return;
    const n = novas.length ? novas : [""];
    setLinhas(n);
    setForm((f) => ({ ...f, exames_solicitados: n.join("\n") }));
  };

  /** Enter/escolha na lista: vai para a próxima linha vazia (cria uma se precisar). */
  const avancar = (idx: number, base: string[] = linhas) => {
    let b = base;
    if (b[b.length - 1]?.trim()) b = [...b, ""];
    const vazio = b.findIndex((l, i) => i > idx && !l.trim());
    if (vazio >= 0) {
      if (b !== linhas) atualizarLinhas(b);
      focoApos.current = vazio;
      if (b === linhas) focarLinha(vazio);
      return;
    }
    const next = [...b];
    next.splice(idx + 1, 0, "");
    focoApos.current = idx + 1;
    atualizarLinhas(next);
  };

  const dirty = useMemo(() => baseline !== "" && snapshot(form) !== baseline, [form, baseline]);

  const salvar = (silencioso = false): Promise<boolean> => {
    const p = filaSalvar.current.then(() => salvarAgora(silencioso));
    filaSalvar.current = p.catch(() => undefined);
    return p;
  };

  const salvarAgora = async (silencioso = false): Promise<boolean> => {
    if (somenteLeitura) return false;
    const dados = paraSalvar(form);
    if (!dados.exames_solicitados.trim()) {
      if (!silencioso) void msg.warning("Informe os exames solicitados.");
      return false;
    }
    if (!silencioso) setSaving(true);
    try {
      const idAtual = pedidoIdRef.current;
      const r = await api.pedidoExameSave(prontuarioId, {
        exames_solicitados: dados.exames_solicitados,
        observacoes: dados.observacoes,
        observacoes_imagem: dados.observacoes_imagem,
        cid_codigo: dados.cid_codigo,
        cid_descricao: dados.cid_descricao,
        pedido_id: idAtual,
        novo: idAtual == null,
      });
      // Pedido novo: daqui em diante grava sempre nele (não cria outro a cada salvamento).
      setPedidoId(r.pedido?.id ?? null);
      setPedidos(r.pedidos ?? []);
      setBaseline(snapshot(form));
      onMudou?.();
      return true;
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) {
        if (!silencioso) void msg.warning(e.message);
        onConsultaEncerrada?.();
        return false;
      }
      if (!silencioso) void msg.error(e instanceof ApiError ? e.message : "Erro ao salvar o pedido");
      return false;
    } finally {
      setSaving(false);
    }
  };

  const indicador = useAutoSalvar({ chave: snapshot(form), dirty, desligado: somenteLeitura, salvar });

  const imprimir = async () => {
    try {
      // Com alteração não salva: salva antes (o PDF sai do que está gravado).
      // Abre direto a janela da impressora (igual ao Clinicar). Só ESTE pedido.
      if (dirty || pedidoIdRef.current == null) {
        if (!(await salvar())) return;
      }
      await api.pedidoExameImprimir(prontuarioId, pedidoIdRef.current);
    } catch (e) {
      void msg.error(e instanceof ApiError ? e.message : "Erro ao gerar PDF");
    }
  };

  /** Grava o que está na tela (se tiver exame) antes de trocar de pedido. */
  const guardarAntesDeTrocar = async (): Promise<boolean> => {
    if (!dirty) return true;
    if (!paraSalvar(form).exames_solicitados.trim()) return true; // nada para guardar
    return salvar();
  };

  /** "Novo pedido": folha em branco; o anterior fica guardado e sai sozinho. */
  const novoPedido = async () => {
    if (!(await guardarAntesDeTrocar())) return;
    const v = VAZIO();
    setForm(v);
    setLinhas([""]);
    setBaseline(snapshot(v));
    setPedidoId(null);
    focarLinha(0);
  };

  /** Excluir o pedido aberto (só com a consulta aberta; o servidor confere). */
  const excluirPedido = async () => {
    const id = pedidoIdRef.current;
    if (id == null) return;
    const ok = await msg.confirm({
      title: "Excluir pedido",
      message: "Excluir este pedido de exames?",
      confirmLabel: "Excluir",
    });
    if (!ok) return;
    try {
      await filaSalvar.current;
      mostrarPedido(await api.pedidoExameExcluir(prontuarioId, id));
      onMudou?.();
    } catch (e) {
      void msg.error(e instanceof ApiError ? e.message : "Erro ao excluir o pedido");
    }
  };

  const abrirPedido = async (id: number) => {
    if (id === pedidoIdRef.current) return;
    if (!(await guardarAntesDeTrocar())) return;
    try {
      mostrarPedido(await api.pedidoExameGet(prontuarioId, id));
    } catch (e) {
      void msg.error(e instanceof ApiError ? e.message : "Erro ao abrir o pedido");
    }
  };

  return (
    <div className="doc-painel pedido">
      <header className="doc-painel__topo">
        <h2>Pedido de exames</h2>
        <span>{pacienteNome}</span>
      </header>
      {somenteLeitura ? <p className="doc-aviso">Consulta finalizada: pedido só para leitura e impressão.</p> : null}
      {pedidos.length > 1 || (pedidos.length === 1 && pedidoId == null) || (!somenteLeitura && pedidoId != null) ? (
        <nav
          className="cc-abas pedido__abas flex-wrap items-center"
          style={{ gap: "0.5rem", marginBottom: "0.5rem" }}
          aria-label="Pedidos deste atendimento"
        >
          {pedidos.map((p, i) => (
            <button
              key={p.id}
              type="button"
              className={`cc-aba${p.id === pedidoId ? " cc-aba--ativa" : ""}`}
              style={ABA_PEDIDO}
              title={p.resumo}
              onClick={() => void abrirPedido(p.id)}
            >
              Pedido {i + 1}
              <small> ({p.total_exames})</small>
            </button>
          ))}
          {pedidoId == null && pedidos.length > 0 ? (
            <span className="cc-aba cc-aba--ativa" style={ABA_PEDIDO}>
              Pedido {pedidos.length + 1} (novo)
            </span>
          ) : null}
          {!somenteLeitura && pedidoId != null ? (
            <button
              type="button"
              className="btn btn-secondary btn-sm ml-auto"
              title="Abre um pedido em branco. O atual fica guardado e imprime sozinho."
              onClick={() => void novoPedido()}
            >
              <Plus className="h-4 w-4" /> Novo pedido
            </button>
          ) : null}
          {!somenteLeitura && pedidoId != null ? (
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              title="Excluir este pedido"
              aria-label="Excluir este pedido"
              onClick={() => void excluirPedido()}
            >
              <Trash2 className="h-4 w-4" />
            </button>
          ) : null}
        </nav>
      ) : null}
      <label className="doc-rotulo">
        Exames solicitados <small>(Enter vai para o próximo)</small>
      </label>
      <div className="pedido__lista" ref={listaRef}>
        {linhas.map((linha, idx) => (
          <div key={idx} className="pedido__linha">
            <span className="pedido__n">{idx + 1}.</span>
            <NomeAutocomplete
              className="pedido__input"
              value={linha}
              readOnly={somenteLeitura}
              placeholder={idx === 0 ? "Digite o exame (ex.: HEMOGRAMA)" : `Exame ${idx + 1}`}
              buscar={(q) => api.pedidoExameSugestoes(prontuarioId, q).then((r) => r.itens)}
              onChange={(v) => atualizarLinhas(linhas.map((l, i) => (i === idx ? upperPrompt(v) : l)))}
              onSelecionar={(nome) => avancar(idx, linhas.map((l, i) => (i === idx ? upperPrompt(nome) : l)))}
              focoInicial={idx === 0}
              onKeyDown={(e) => {
                if (somenteLeitura) return;
                if (e.key === "Enter") {
                  e.preventDefault();
                  avancar(idx);
                }
              }}
            />
            {linha.trim() ? (
              (() => {
                const cat = categoriaExame(linha, correcoes);
                return (
                  <button
                    type="button"
                    className={`pedido__cat pedido__cat--${cat}`}
                    disabled={somenteLeitura}
                    title={
                      somenteLeitura
                        ? CATEGORIA_EXAME_LABEL[cat]
                        : `${CATEGORIA_EXAME_LABEL[cat]} — clique para mudar (o sistema lembra)`
                    }
                    onClick={() => void trocarCategoria(linha)}
                  >
                    {cat === "lab" ? "Lab" : "Imagem"}
                  </button>
                );
              })()
            ) : null}
            {!somenteLeitura && !(idx === linhas.length - 1 && !linha.trim()) ? (
              <button
                type="button"
                className="pedido__del"
                title="Remover linha"
                onClick={() => atualizarLinhas(linhas.filter((_, i) => i !== idx))}
              >
                ×
              </button>
            ) : null}
          </div>
        ))}
      </div>
      {folhas.length > 1 ? (
        <p className="pedido__folhas">
          Sai em {folhas.length} pedidos separados:{" "}
          {folhas.map((f) => `${CATEGORIA_EXAME_LABEL[f.categoria]} (${f.exames.length})`).join(" e ")}.
        </p>
      ) : null}
      {/* o campo de CID já tem o próprio título "CID-10:" */}
      <div className="pedido__cid">
        <CidAutocomplete
          codigo={form.cid_codigo ?? ""}
          descricao={form.cid_descricao ?? ""}
          disabled={somenteLeitura}
          onChange={(codigo, descricao) => setForm((f) => ({ ...f, cid_codigo: codigo, cid_descricao: descricao }))}
        />
      </div>
      <div className={`pedido__indicacoes${folhas.length > 1 || form.observacoes_imagem?.trim() ? " pedido__indicacoes--duas" : ""}`}>
        <div className="pedido__indicacao">
          <label className="pedido__indicacao-titulo" htmlFor={`pedido-obs-${prontuarioId}`}>
            Indicação clínica / observações
            {folhas.length > 1 ? <small>laboratório{form.observacoes_imagem?.trim() ? "" : " e imagem"}</small> : null}
          </label>
          <textarea
            id={`pedido-obs-${prontuarioId}`}
            className="doc-area pedido__indicacao-area"
            rows={4}
            value={form.observacoes ?? ""}
            readOnly={somenteLeitura}
            placeholder="Ex.: DOR ABDOMINAL HÁ 5 DIAS"
            onChange={(e) => setForm((f) => ({ ...f, observacoes: upperPrompt(e.target.value) }))}
          />
        </div>
        {folhas.length > 1 || form.observacoes_imagem?.trim() ? (
          <div className="pedido__indicacao pedido__indicacao--imagem">
            <label className="pedido__indicacao-titulo" htmlFor={`pedido-obs-img-${prontuarioId}`}>
              Indicação para imagem
              <small>opcional — vazio: repete a do lado</small>
            </label>
            <textarea
              id={`pedido-obs-img-${prontuarioId}`}
              className="doc-area pedido__indicacao-area"
              rows={4}
              value={form.observacoes_imagem ?? ""}
              readOnly={somenteLeitura}
              placeholder={form.observacoes?.trim() || "Ex.: INVESTIGAR LINFONODOS"}
              onChange={(e) => setForm((f) => ({ ...f, observacoes_imagem: upperPrompt(e.target.value) }))}
            />
          </div>
        ) : null}
      </div>
      <DocAcoes indicador={indicador} saving={saving} onVoltar={onVoltar} onImprimir={() => void imprimir()} />
    </div>
  );
}
