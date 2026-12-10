import { useCallback, useEffect, useState, type ReactNode } from "react";
import {
  CircleAlert,
  CircleCheck,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  Info,
  Play,
  RefreshCw,
} from "lucide-react";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  Button,
  Callout,
  Input,
  Panel,
  Select,
  SettingGroup,
  SettingRow,
  Skeleton,
} from "@/components/ui";
import { cn } from "@/lib/cn";
import { duration, sentence } from "@/lib/format";
import {
  ipc,
  toFixError,
  type FixError,
  type ModelCheck,
  type ModelInfo,
  type ProviderId,
} from "@/lib/ipc";
import { findModel, suggestModel } from "@/lib/models";
import { useAppStore } from "@/store/useAppStore";

const OLLAMA_STARTER = "qwen3.5:4b";

const PROVIDERS: {
  id: ProviderId;
  label: string;
  needsKey: boolean;
  keyUrl?: string;
  docsUrl: string;
  note: string;
  listNote: string;
}[] = [
  {
    id: "gemini",
    label: "Google Gemini",
    needsKey: true,
    keyUrl: "https://aistudio.google.com/app/apikey",
    docsUrl: "https://ai.google.dev/gemini-api/docs/models",
    note: "A free tier is available and is enough for everyday use.",
    listNote: "The text models your key can use, fetched from Google.",
  },
  {
    id: "openAiCompatible",
    label: "OpenAI-compatible",
    needsKey: true,
    keyUrl: "https://platform.openai.com/api-keys",
    docsUrl: "https://platform.openai.com/docs/models",
    note: "Works with OpenAI, OpenRouter, Groq, LM Studio and anything else speaking the same API. Set the endpoint below.",
    listNote: "Fetched from the endpoint below.",
  },
  {
    id: "ollama",
    label: "Ollama",
    needsKey: false,
    docsUrl: "https://ollama.com/library",
    note: "Runs entirely on your machine. No API key, no network, and your text never leaves the computer.",
    listNote: "The models installed on this machine. Refreshes when you come back to this window.",
  },
];

type Check =
  | { status: "idle" }
  | { status: "running" }
  | { status: "passed"; result: ModelCheck }
  | { status: "failed"; error: FixError };

export function ProvidersPanel() {
  const settings = useAppStore((state) => state.settings);
  const backend = useAppStore((state) => state.secretBackend);
  const update = useAppStore((state) => state.update);

  const [models, setModels] = useState<ModelInfo[] | null>(null);
  const [modelsError, setModelsError] = useState<FixError | null>(null);
  const [loadingModels, setLoadingModels] = useState(false);
  const [hasKey, setHasKey] = useState(false);
  const [keyDraft, setKeyDraft] = useState("");
  const [keyVisible, setKeyVisible] = useState(false);
  const [keySaved, setKeySaved] = useState(false);
  const [endpointDraft, setEndpointDraft] = useState("");
  const [check, setCheck] = useState<Check>({ status: "idle" });

  const active = settings?.activeProvider ?? "gemini";
  const meta = PROVIDERS.find((provider) => provider.id === active) ?? PROVIDERS[0]!;
  const profile = settings?.providers.find((p) => p.id === active);
  const savedEndpoint = profile?.baseUrl ?? "";
  const savedModel = profile?.model ?? "";

  useEffect(() => {
    setModels(null);
    setModelsError(null);
    setKeyDraft("");
    setKeySaved(false);
    void ipc.hasApiKey(active).then(setHasKey);
  }, [active]);

  useEffect(() => {
    setEndpointDraft(savedEndpoint);
  }, [active, savedEndpoint]);

  useEffect(() => {
    setCheck({ status: "idle" });
  }, [active, savedModel, savedEndpoint]);

  const loadModels = useCallback(async () => {
    setLoadingModels(true);
    setModelsError(null);
    try {
      setModels(await ipc.listModels(active));
    } catch (error) {
      setModelsError(toFixError(error));
      setModels([]);
    } finally {
      setLoadingModels(false);
    }
  }, [active]);

  const canList = !meta.needsKey || hasKey;

  useEffect(() => {
    if (canList) void loadModels();
  }, [canList, loadModels]);

  useEffect(() => {
    const refresh = () => {
      if (canList) void loadModels();
    };
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [canList, loadModels]);

  if (!settings || !profile) return null;

  const setProfile = (patch: Partial<typeof profile>) =>
    update({
      providers: settings.providers.map((p) => (p.id === active ? { ...p, ...patch } : p)),
    });

  const saveKey = async () => {
    await ipc.setApiKey(active, keyDraft);
    setHasKey(keyDraft.trim().length > 0);
    setKeyDraft("");
    setKeySaved(true);
    await loadModels();
  };

  const commitEndpoint = async () => {
    const next = endpointDraft.trim();
    if (next === savedEndpoint) return;
    await setProfile({ baseUrl: next.length > 0 ? next : null });
    if (canList) await loadModels();
  };

  const runCheck = async () => {
    setCheck({ status: "running" });
    try {
      setCheck({ status: "passed", result: await ipc.testModel(active) });
    } catch (error) {
      setCheck({ status: "failed", error: toFixError(error) });
    }
  };

  const listed = models ?? [];
  const current = findModel(active, listed, profile.model);
  const modelOptions = listed.map((model) => ({ value: model.id, label: model.label }));
  if (!current) {
    modelOptions.unshift({
      value: profile.model,
      label: models && listed.length > 0 ? `${profile.model} (not offered)` : profile.model,
    });
  }

  const missing = !current && !modelsError && models !== null && listed.length > 0;
  const suggestion = missing ? suggestModel(active, listed) : undefined;
  const ollamaUnreachable = active === "ollama" && modelsError?.code === "network";
  const ollamaEmpty = active === "ollama" && !modelsError && models !== null && listed.length === 0;
  const endpoint = profile.baseUrl || DEFAULT_ENDPOINTS[active];

  return (
    <Panel
      title="Providers & models"
      description="Which AI service corrects your text. You can switch at any time."
    >
      <SettingGroup title="Provider">
        {PROVIDERS.map((provider) => (
          <button
            key={provider.id}
            onClick={() => void update({ activeProvider: provider.id })}
            aria-pressed={provider.id === active}
            className={cn(
              "block w-full px-4 py-3 text-left transition-colors duration-fast ease-out",
              provider.id === active ? "bg-accent-subtle" : "hover:bg-hover/50",
            )}
          >
            <span className="flex items-center gap-2">
              <span className="text-sm font-medium text-fg">{provider.label}</span>
              {provider.id === active ? (
                <span className="text-2xs font-medium text-accent">Active</span>
              ) : null}
              {!provider.needsKey ? (
                <span className="text-2xs text-faint">no key needed</span>
              ) : null}
            </span>
            <p className="mt-1 text-xs leading-relaxed text-muted">{provider.note}</p>
          </button>
        ))}
      </SettingGroup>

      {meta.needsKey ? (
        <SettingGroup
          title="Authentication"
          description={
            backend === "keychain"
              ? "Keys are stored in your system keychain and never sent to this window."
              : "No system keychain was found, so keys are stored in an encrypted file in ZyntaxAI's data directory."
          }
        >
          <SettingRow
            label="API key"
            description={
              hasKey ? "A key is stored. Enter a new one to replace it." : "No key stored yet."
            }
            stacked
            control={
              <form
                className="flex gap-2"
                onSubmit={(event) => {
                  event.preventDefault();
                  if (keyDraft.trim().length > 0) void saveKey();
                }}
              >
                <Input
                  type={keyVisible ? "text" : "password"}
                  value={keyDraft}
                  onChange={(event) => {
                    setKeyDraft(event.target.value);
                    setKeySaved(false);
                  }}
                  placeholder={hasKey ? "••••••••••••••••" : "Paste your API key"}
                  spellCheck={false}
                  autoComplete="off"
                  aria-label="API key"
                />
                <Button
                  variant="secondary"
                  icon
                  onClick={() => setKeyVisible((visible) => !visible)}
                  aria-label={keyVisible ? "Hide API key" : "Show API key"}
                >
                  {keyVisible ? <EyeOff /> : <Eye />}
                </Button>
                <Button type="submit" variant="primary" disabled={keyDraft.trim().length === 0}>
                  Save
                </Button>
              </form>
            }
          />

          {meta.keyUrl ? (
            <SettingRow
              label="Don't have a key?"
              description="Opens the provider's console in your browser."
              control={
                <Button
                  variant="secondary"
                  size="md"
                  onClick={() => meta.keyUrl && void openUrl(meta.keyUrl)}
                >
                  <ExternalLink />
                  Get a key
                </Button>
              }
            />
          ) : null}
        </SettingGroup>
      ) : null}

      {keySaved ? (
        <Callout tone="success" icon={<CircleCheck />} className="mb-7">
          Key saved.
        </Callout>
      ) : null}

      <SettingGroup title="Model">
        <SettingRow
          label="Model"
          description={canList ? meta.listNote : "Save an API key above to load the list."}
          control={
            <div className="flex w-64 items-center gap-2">
              {models === null && loadingModels ? (
                <Skeleton className="h-control-md flex-1" />
              ) : (
                <Select
                  value={current?.id ?? profile.model}
                  onValueChange={(model) => void setProfile({ model })}
                  options={modelOptions}
                  aria-label="Model"
                />
              )}
              <Button
                variant="secondary"
                icon
                onClick={() => void loadModels()}
                disabled={loadingModels || !canList}
                aria-label="Refresh the model list"
              >
                <RefreshCw className={cn(loadingModels && "animate-spin")} />
              </Button>
            </div>
          }
        />
        <SettingRow
          label="Test"
          description={<CheckResult check={check} canRun={canList} />}
          control={
            <Button
              variant="secondary"
              size="md"
              onClick={() => void runCheck()}
              disabled={!canList || check.status === "running"}
            >
              <Play />
              {check.status === "running" ? "Testing…" : "Test model"}
            </Button>
          }
        />
        <SettingRow
          label="Documentation"
          description="What each model is good at, and what it costs."
          control={
            <Button variant="secondary" size="md" onClick={() => void openUrl(meta.docsUrl)}>
              <ExternalLink />
              Model docs
            </Button>
          }
        />
      </SettingGroup>

      <div className="mb-8 space-y-3 empty:hidden">
        {missing ? (
          <Callout
            tone="warning"
            icon={<CircleAlert />}
            title={`${profile.model} is not in the list`}
            action={
              suggestion ? (
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => void setProfile({ model: suggestion.id })}
                >
                  Use {suggestion.label}
                </Button>
              ) : null
            }
          >
            {active === "ollama"
              ? `It is not installed on this machine, so corrections will fail. Pick an installed model, or install it with: ollama pull ${profile.model}`
              : `${meta.label} does not offer it to your key, so corrections will fail. Providers retire older models from time to time. Pick another one above.`}
          </Callout>
        ) : null}

        {ollamaUnreachable || ollamaEmpty ? (
          <OllamaSetup unreachable={ollamaUnreachable} endpoint={endpoint} />
        ) : null}

        {modelsError && !ollamaUnreachable ? (
          <Callout tone="warning" icon={<CircleAlert />} title="Could not load the model list">
            {sentence(modelsError.message)}. {modelsError.remedy}
          </Callout>
        ) : null}
      </div>

      <SettingGroup title="Connection">
        <SettingRow
          label="Endpoint"
          description={
            active === "openAiCompatible"
              ? "Point this at OpenRouter, Groq, LM Studio or any other compatible server. Saved when you leave the field."
              : "Leave blank to use the provider's default. Saved when you leave the field."
          }
          stacked
          control={
            <Input
              value={endpointDraft}
              onChange={(event) => setEndpointDraft(event.target.value)}
              onBlur={() => void commitEndpoint()}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  void commitEndpoint();
                } else if (event.key === "Escape") {
                  setEndpointDraft(savedEndpoint);
                }
              }}
              placeholder={DEFAULT_ENDPOINTS[active]}
              spellCheck={false}
              aria-label="Endpoint"
            />
          }
        />
      </SettingGroup>

      {active === "ollama" && listed.length > 0 ? (
        <Callout tone="neutral" icon={<Info />} title="Adding another model">
          ZyntaxAI lists the models already installed on this machine and does not download them.
          Pull one from a terminal, then come back to this window and the list refreshes on its
          own:
          <Command>ollama pull {OLLAMA_STARTER}</Command>
          <span className="mt-2 block">
            Smaller models answer faster, larger ones correct better. Browse them with the Model
            docs button above.
          </span>
        </Callout>
      ) : null}
    </Panel>
  );
}

function CheckResult({ check, canRun }: { check: Check; canRun: boolean }) {
  if (!canRun) return <>Save an API key first.</>;
  if (check.status === "passed") {
    return (
      <span className="block text-success" role="status">
        Works. Answered in {duration(check.result.elapsedMs)}: “{check.result.corrected.trim()}”
      </span>
    );
  }
  if (check.status === "failed") {
    return (
      <span className="block" role="status">
        <span className="block text-danger">{sentence(check.error.message)}</span>
        <span className="mt-0.5 block">{check.error.remedy}</span>
      </span>
    );
  }
  return <>Sends one short sentence with a few typos and shows the answer.</>;
}

function Command({ children }: { children: ReactNode }) {
  return (
    <code
      data-selectable
      className="mt-2 block rounded-md bg-inset px-2.5 py-1.5 font-mono text-xs text-fg select-text"
    >
      {children}
    </code>
  );
}

function OllamaSetup({ unreachable, endpoint }: { unreachable: boolean; endpoint: string }) {
  return (
    <Callout
      tone="accent"
      icon={<Info />}
      title={unreachable ? "Ollama is not running" : "No models installed yet"}
      action={
        <Button
          variant="secondary"
          size="sm"
          onClick={() => void openUrl("https://ollama.com/download")}
        >
          <Download />
          Get Ollama
        </Button>
      }
    >
      {unreachable ? (
        <p>
          ZyntaxAI could not reach Ollama at {endpoint}. If Ollama is installed, start it from
          your start menu or app launcher. If not, set it up like this:
        </p>
      ) : (
        <p>Ollama is running, but it has no model to correct text with yet.</p>
      )}
      <ol className="mt-2 list-decimal space-y-2 pl-4">
        {unreachable ? (
          <li>Install Ollama from ollama.com/download and open it once.</li>
        ) : null}
        <li>
          Open a terminal (PowerShell on Windows) and download a model. It is a few gigabytes, so this can take a while:
          <Command>ollama pull {OLLAMA_STARTER}</Command>
        </li>
        <li>Come back to this window. The list refreshes and you can pick the model above.</li>
      </ol>
    </Callout>
  );
}

const DEFAULT_ENDPOINTS: Record<ProviderId, string> = {
  gemini: "https://generativelanguage.googleapis.com/v1beta",
  openAiCompatible: "https://api.openai.com/v1",
  ollama: "http://localhost:11434",
};
