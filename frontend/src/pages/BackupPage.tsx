import {
  ArchiveRestore,
  CalendarClock,
  DatabaseBackup,
  Download,
  FileArchive,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { PageHeader } from "../components/PageHeader";
import { ApiError, api, type BackupAutoInfo } from "../lib/api";
import { useAuth } from "../lib/authContext";
import { temModulo } from "../lib/permissoes";
import { useMessageBox } from "../lib/messageBoxContext";
import { SaveFileCancelled } from "../lib/saveFile";
import { waitForApiRestart } from "../lib/waitForApiRestart";

function formatBytes(n: number) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

export function BackupPage() {
  const msg = useMessageBox();
  const { permissoes } = useAuth();
  /** Restaurar substitui todos os dados: permissão separada (só admin por padrão). */
  const podeRestaurar = temModulo(permissoes, "backup_restaurar");
  const fileRef = useRef<HTMLInputElement>(null);
  const [backups, setBackups] = useState<
    Awaited<ReturnType<typeof api.backupList>>["backups"]
  >([]);
  const [incluirAuth, setIncluirAuth] = useState(true);
  const [loading, setLoading] = useState(true);
  const [baixando, setBaixando] = useState(false);
  const [restaurando, setRestaurando] = useState(false);
  const [arquivoRestore, setArquivoRestore] = useState<File | null>(null);
  const [auto, setAuto] = useState<BackupAutoInfo | null>(null);
  const [autoForm, setAutoForm] = useState<BackupAutoInfo["config"] | null>(null);
  const [autoSalvando, setAutoSalvando] = useState(false);
  const [autoRodando, setAutoRodando] = useState(false);

  const carregarAuto = useCallback(async () => {
    try {
      const d = await api.backupAuto();
      setAuto(d);
      setAutoForm(d.config);
    } catch (e) {
      void msg.error(e instanceof ApiError ? e.message : "Erro ao carregar backup automático");
    }
  }, [msg]);

  useEffect(() => {
    void carregarAuto();
  }, [carregarAuto]);

  async function salvarAuto() {
    if (!autoForm) return;
    setAutoSalvando(true);
    try {
      const d = await api.backupAutoSalvar(autoForm);
      setAuto(d);
      setAutoForm(d.config);
      void msg.success("Backup automático salvo.");
    } catch (e) {
      void msg.error(e instanceof ApiError ? e.message : "Erro ao salvar");
    } finally {
      setAutoSalvando(false);
    }
  }

  async function rodarAutoAgora() {
    setAutoRodando(true);
    try {
      const d = await api.backupAutoAgora();
      setAuto(d);
      if (d.aviso) void msg.warning(d.aviso);
      else void msg.success("Backup feito.");
    } catch (e) {
      void msg.error(e instanceof ApiError ? e.message : "Erro ao fazer backup");
    } finally {
      setAutoRodando(false);
    }
  }

  function escolherUnidade(letra: string) {
    if (!autoForm) return;
    if (!letra) {
      setAutoForm({ ...autoForm, pasta: "" });
      return;
    }
    const atual = autoForm.pasta.trim();
    const resto = /^[a-zA-Z]:\\/.test(atual) ? atual.slice(2) : "\\MedPronto-Backup";
    setAutoForm({ ...autoForm, pasta: `${letra}${resto}` });
  }

  const unidadeAtual = autoForm?.pasta.trim()
    ? autoForm.pasta.trim().slice(0, 2).toUpperCase()
    : "";

  const carregar = useCallback(async () => {
    setLoading(true);
    try {
      const data = await api.backupList();
      setBackups(data.backups);
    } catch (e) {
      void msg.error(e instanceof ApiError ? e.message : "Erro ao carregar");
    } finally {
      setLoading(false);
    }
  }, [msg]);

  useEffect(() => {
    void carregar();
  }, [carregar]);

  async function baixar() {
    setBaixando(true);
    try {
      const r = await api.backupDownload(incluirAuth);
      void msg.success(`Backup salvo: ${r.nome}`);
      await carregar();
    } catch (e) {
      if (e instanceof SaveFileCancelled) return;
      void msg.error(e instanceof ApiError ? e.message : "Erro ao gerar backup");
    } finally {
      setBaixando(false);
    }
  }

  function escolherArquivoRestore() {
    fileRef.current?.click();
  }

  function onArquivoRestoreChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0] ?? null;
    if (!file) {
      setArquivoRestore(null);
      return;
    }
    if (!file.name.toLowerCase().endsWith(".zip")) {
      setArquivoRestore(null);
      e.target.value = "";
      void msg.warning("Escolha um arquivo .zip de backup do MedPronto.");
      return;
    }
    setArquivoRestore(file);
  }

  async function restaurar() {
    if (!arquivoRestore) {
      void msg.warning('Primeiro clique no botão azul "Escolher arquivo .zip".');
      escolherArquivoRestore();
      return;
    }

    const ok = await msg.confirm({
      title: "Confirmar restauração",
      message:
        `Arquivo: ${arquivoRestore.name}\n\n` +
        "Isso substitui TODOS os dados atuais pelo conteúdo deste backup.\n\n" +
        "O MedPronto reinicia sozinho em alguns segundos.",
      confirmLabel: "Sim, restaurar",
      cancelLabel: "Não, voltar",
    });
    if (!ok) return;

    setRestaurando(true);
    try {
      await api.backupRestaurar(arquivoRestore);
      void msg.info(
        "Reiniciando o MedPronto… o servidor vai cair e voltar em alguns segundos.",
      );
      const voltou = await waitForApiRestart();
      if (!voltou) {
        void msg.warning(
          "Demorou mais que o esperado. Se a tela de login já abriu, continue por ela.",
        );
      }
      window.location.href = "/login?restaurado=1";
    } catch (e) {
      void msg.error(e instanceof ApiError ? e.message : "Erro ao restaurar");
      setRestaurando(false);
    }
  }

  return (
    <div className="page-stack flex-1 min-h-0 overflow-hidden">
      <PageHeader
        title="Backup"
        subtitle="Cópia de segurança dos seus dados — agenda.db e WhatsApp"
      />
      <div className="flex-1 min-h-0 overflow-auto px-4 pb-4 grid gap-4 content-start items-start xl:grid-cols-2">
        {auto && autoForm && (
          <div className="est-card p-4 w-full min-w-0 space-y-4">
            <h2 className="m-0 text-base font-semibold flex items-center gap-2">
              <CalendarClock className="h-5 w-5" />
              Backup automático diário
            </h2>
            <p className="m-0 text-sm text-[var(--text-2)]">
              Uma vez por dia, a partir da hora escolhida, o servidor guarda um .zip
              completo (banco, anexos, WhatsApp). Ficam só os mais recentes. Se a
              pasta escolhida não estiver disponível (ex.: pendrive fora), salva na
              pasta padrão.
            </p>
            <label className="flex items-center gap-2 text-sm cursor-pointer">
              <input
                type="checkbox"
                className="h-4 w-4"
                checked={autoForm.ativo}
                onChange={(e) => setAutoForm({ ...autoForm, ativo: e.target.checked })}
              />
              Fazer backup automático todo dia
            </label>
            <div className="grid gap-3 sm:grid-cols-[10rem_1fr]">
              <label className="text-sm">
                <span className="block mb-1 text-[var(--muted)]">Unidade (servidor)</span>
                <select
                  className="legacy-input w-full"
                  value={unidadeAtual}
                  onChange={(e) => escolherUnidade(e.target.value)}
                >
                  <option value="">Padrão</option>
                  {auto.unidades.map((u) => (
                    <option key={u.letra} value={u.letra}>
                      {u.letra}
                      {u.livre != null ? ` (${formatBytes(u.livre)} livres)` : ""}
                    </option>
                  ))}
                  {unidadeAtual &&
                    !auto.unidades.some((u) => u.letra === unidadeAtual) && (
                      <option value={unidadeAtual}>{unidadeAtual} (não encontrada)</option>
                    )}
                </select>
              </label>
              <label className="text-sm">
                <span className="block mb-1 text-[var(--muted)]">Pasta</span>
                <input
                  className="legacy-input w-full"
                  value={autoForm.pasta}
                  placeholder={auto.pasta_padrao}
                  style={{ textTransform: "none" }}
                  onChange={(e) => setAutoForm({ ...autoForm, pasta: e.target.value })}
                />
              </label>
              <label className="text-sm">
                <span className="block mb-1 text-[var(--muted)]">A partir de</span>
                <select
                  className="legacy-input w-full"
                  value={autoForm.hora}
                  onChange={(e) => setAutoForm({ ...autoForm, hora: Number(e.target.value) })}
                >
                  {Array.from({ length: 24 }, (_, h) => (
                    <option key={h} value={h}>
                      {String(h).padStart(2, "0")}:00
                    </option>
                  ))}
                </select>
              </label>
              <label className="text-sm">
                <span className="block mb-1 text-[var(--muted)]">Guardar os últimos</span>
                <select
                  className="legacy-input w-full"
                  value={autoForm.manter}
                  onChange={(e) => setAutoForm({ ...autoForm, manter: Number(e.target.value) })}
                >
                  {[3, 5, 7, 10, 15, 30].map((n) => (
                    <option key={n} value={n}>
                      {n} backups
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <p className="m-0 text-xs text-[var(--muted)]">
              Vazio = pasta padrão: {auto.pasta_padrao}
            </p>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                className="btn btn-primary"
                disabled={autoSalvando}
                onClick={() => void salvarAuto()}
              >
                {autoSalvando ? "Salvando…" : "Salvar"}
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                disabled={autoSalvando}
                onClick={() => setAutoForm({ ...autoForm, pasta: "" })}
              >
                Usar pasta padrão
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                disabled={autoRodando}
                onClick={() => void rodarAutoAgora()}
              >
                {autoRodando ? "Fazendo backup…" : "Fazer agora"}
              </button>
            </div>
            <div className="text-sm space-y-1">
              <div>
                <strong>Último:</strong>{" "}
                {auto.status.ultimo_em
                  ? new Date(auto.status.ultimo_em).toLocaleString("pt-BR")
                  : "ainda não feito"}
              </div>
              {auto.status.ultimo_aviso && (
                <div className="text-[var(--danger,#b91c1c)]">{auto.status.ultimo_aviso}</div>
              )}
              <div className="text-[var(--muted)]">Salvando em: {auto.pasta_efetiva}</div>
            </div>
            {auto.arquivos.length > 0 && (
              <ul className="m-0 p-0 list-none space-y-1 text-sm">
                {auto.arquivos.map((b) => (
                  <li key={b.nome} className="flex justify-between gap-4">
                    <span>{b.nome}</span>
                    <span className="text-[var(--muted)] shrink-0">{formatBytes(b.tamanho)}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        <div className="est-card p-4 w-full min-w-0 space-y-4">
          <h2 className="m-0 text-base font-semibold flex items-center gap-2">
            <DatabaseBackup className="h-5 w-5" />
            Fazer backup
          </h2>
          <p className="m-0 text-sm text-[var(--text-2)]">
            Gera um arquivo .zip com o banco de dados. Ao salvar, você escolhe a
            pasta (Desktop, pendrive, etc.). Pode incluir a sessão do WhatsApp
            para não precisar escanear o QR de novo.
          </p>
          <label className="flex items-center gap-2 text-sm cursor-pointer">
            <input
              type="checkbox"
              checked={incluirAuth}
              onChange={(e) => setIncluirAuth(e.target.checked)}
              className="h-4 w-4"
            />
            Incluir WhatsApp (sessão em data/auth)
          </label>
          <button
            type="button"
            className="btn btn-primary agenda-big-action"
            disabled={baixando}
            onClick={() => void baixar()}
          >
            <Download size={20} />
            {baixando ? "Gerando…" : "Salvar backup…"}
          </button>
        </div>

        {podeRestaurar ? (
        <div className="est-card p-4 w-full min-w-0 space-y-4">
          <h2 className="m-0 text-base font-semibold flex items-center gap-2">
            <ArchiveRestore className="h-5 w-5" />
            Restaurar backup
          </h2>
          <p className="m-0 text-sm text-[var(--text-2)]">
            Siga os dois passos abaixo, nesta ordem.
          </p>

          <input
            ref={fileRef}
            type="file"
            accept=".zip,application/zip"
            className="backup-file-input-hidden"
            onChange={onArquivoRestoreChange}
          />

          <div className="backup-restore-passo">
            <div className="backup-restore-passo__num">1</div>
            <div className="backup-restore-passo__corpo">
              <p className="backup-restore-passo__titulo">Escolher o arquivo</p>
              <p className="backup-restore-passo__hint">
                Clique no botão para abrir e selecionar o .zip do backup.
              </p>
              <button
                type="button"
                className="btn btn-primary agenda-big-action"
                disabled={restaurando}
                onClick={escolherArquivoRestore}
              >
                <FileArchive size={20} />
                Escolher arquivo .zip
              </button>
              <div
                className={`backup-restore-arquivo${arquivoRestore ? " backup-restore-arquivo--ok" : ""}`}
              >
                {arquivoRestore ? (
                  <>
                    <strong>Arquivo selecionado:</strong> {arquivoRestore.name}
                  </>
                ) : (
                  "Nenhum arquivo escolhido ainda"
                )}
              </div>
            </div>
          </div>

          <div className="backup-restore-passo">
            <div className="backup-restore-passo__num">2</div>
            <div className="backup-restore-passo__corpo">
              <p className="backup-restore-passo__titulo">Restaurar</p>
              <p className="backup-restore-passo__hint">
                Só depois do passo 1. Vai pedir confirmação antes de aplicar.
              </p>
              <button
                type="button"
                className="btn btn-primary agenda-big-action"
                disabled={restaurando || !arquivoRestore}
                onClick={() => void restaurar()}
              >
                {restaurando ? "Restaurando…" : "Restaurar backup"}
              </button>
            </div>
          </div>

          <p className="m-0 text-xs text-[var(--muted)]">
            A cópia dos dados atuais fica guardada em data_pre_restore_… por
            segurança.
          </p>
        </div>
        ) : null}

        <div className="est-card p-4 w-full min-w-0">
          <h2 className="m-0 text-base font-semibold">Backups neste computador</h2>
          <p className="m-0 mt-1 text-sm text-[var(--muted)]">
            Arquivos em data/backups/ (gerados ao baixar)
          </p>
          {loading && (
            <p className="mt-3 text-[var(--muted)]">Carregando…</p>
          )}
          {!loading && backups.length === 0 && (
            <p className="mt-3 text-[var(--text-2)]">Nenhum backup local ainda.</p>
          )}
          {!loading && backups.length > 0 && (
            <ul className="mt-3 space-y-2 text-sm">
              {backups.map((b) => (
                <li key={b.nome} className="flex justify-between gap-4">
                  <span>{b.nome}</span>
                  <span className="text-[var(--muted)] shrink-0">
                    {formatBytes(b.tamanho)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}
