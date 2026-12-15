import { useContext, useEffect, useRef, useState } from "react";
import {
    ModelDownloadFields,
    type ModelNetwork,
    modelNetwork,
} from "../features/settings/sections/ModelDownloadFields.js";
import { autoRollerRuntime } from "../shared/api/autoTiming.js";
import {
    cancelModels,
    getModels,
    manageModels,
    modelJobActive,
    type ModelKind,
    modelName,
    type ModelsReport,
    waitForModels,
} from "../shared/api/models.js";
import { backendMessageText } from "../shared/api/request.js";
import { waitForRuntime } from "../shared/api/runtimePreparation.js";
import { settings, updateSettings } from "../shared/api/settings.js";
import type { JobModel } from "../shared/api/types.js";
import { appContext } from "../shared/appContext.js";
import { formatBytes } from "../shared/format.js";
import { ActionRow, Button, CheckRow, DialogActionRow, MessageText, Modal, StatusPill } from "../ui/index.js";

import { TimingLLMConnection } from "../features/settings/sections/TimingLLMConnection.js";
import { defaultTimingOptions, type TimingOptions } from "../shared/api/timingV2.js";
import { StartupMark } from "./branding/Illustrations.js";

type Phase =
    | "environment"
    | "environment_failed"
    | "checking"
    | "ask"
    | "configure"
    | "issues"
    | "working"
    | "failed"
    | "migration"
    | "connection";
export function StartupGate({ children, onSettings }: { children: React.ReactNode; onSettings?: () => void }) {
    const { lang, prefState } = useContext(appContext);
    const t = lang.modelSetup;
    const [ready, setReady] = useState(false);
    const [phase, setPhase] = useState<Phase>("environment");
    const [environmentPhase, setEnvironmentPhase] = useState("checking");
    const retryScope = useRef<"environment" | "models">("environment");
    const [report, setReport] = useState<ModelsReport | null>(null);
    const [network, setNetwork] = useState<ModelNetwork | null>(null);
    const [job, setJob] = useState<JobModel | null>(null);
    const [error, setError] = useState("");
    const [busy, setBusy] = useState(false);
    const [attempt, setAttempt] = useState(0);
    const [selected, setSelected] = useState<ModelKind[]>([]);
    const [connection, setConnection] = useState<TimingOptions>(defaultTimingOptions);
    const lock = useRef(false);
    const leaving = useRef(false);
    const mounted = useRef(true);
    const polling = useRef(false);
    useEffect(() => {
        mounted.current = true;
        return () => {
            mounted.current = false;
        };
    }, []);
    useEffect(() => {
        let current = true;
        let environment = attempt === 0 || retryScope.current === "environment";
        leaving.current = false;
        setPhase(environment ? "environment" : "checking");
        setJob(null);
        setError("");
        let started: JobModel | null = null;
        void (async () => {
            try {
                if (environment) {
                    setEnvironmentPhase("checking");
                    const runtime = await autoRollerRuntime();
                    if (!current) return;
                    if (!runtime.startup_preparation) {
                        setReady(true);
                        return;
                    }
                    const done = await waitForRuntime(
                        runtime.settings.auto_timing_v2_options?.audio_mode === "vocals",
                        () => current,
                        attempt > 0,
                        state => {
                            if (current) setEnvironmentPhase(state.status);
                        },
                    );
                    if (!current || !done) return;
                    environment = false;
                    setPhase("checking");
                }
                const preferences = await settings();
                if (!current) return;
                setNetwork(modelNetwork(preferences));
                const options = { ...defaultTimingOptions, ...preferences.auto_timing_v2_options };
                setConnection(options);
                if (!preferences.timing_backend_migration_complete) {
                    setPhase("migration");
                    return;
                }
                if (
                    options.alignment_backend === "llm" && !preferences.timing_connection_onboarding_complete
                    && (!options.llm_base_url || !options.llm_model)
                ) {
                    setPhase("connection");
                    return;
                }
                const next = await manageModels("verify", undefined, true);
                started = next;
                if (!current) return;
                setJob(next);
                const result = await waitForModels(next, () => current && !leaving.current, setJob);
                if (!current || leaving.current || !result) return;
                const models = await getModels();
                if (!current || leaving.current) return;
                if (models.startup_issues.length) {
                    showIssues(models);
                } else if (result.status === "failed") {
                    setError(backendMessageText(result.error_message, lang.backendMessages));
                    setPhase("failed");
                } else setReady(true);
            } catch (e) {
                if (current) {
                    setError(backendMessageText(e, lang.backendMessages));
                    setPhase(environment ? "environment_failed" : started ? "checking" : "failed");
                }
            }
        })();
        return () => {
            current = false;
        };
    }, [attempt]);
    const showIssues = (models: ModelsReport) => {
        setReport(models);
        const downloadable = models.startup_issues.filter(issue =>
            issue.origin === "managed"
            && ["download", "repair"].includes(issue.action)
        );
        setSelected(
            !models.onboarding_complete
                ? [(prefState?.lang || "en-US").startsWith("zh") ? "ctc-zh" : "ctc"]
                : downloadable.map(issue => issue.kind),
        );
        setPhase(
            !models.onboarding_complete
                && models.startup_issues.every(issue => issue.status === "missing" && issue.origin === "managed")
                ? "ask"
                : "issues",
        );
    };
    const finish = async (openSettings = false) => {
        if (lock.current) return;
        lock.current = true;
        setBusy(true);
        try {
            const latest = await getModels();
            if (modelJobActive(latest.job) && latest.job) await cancelModels(latest.job);
            await updateSettings({
                model_onboarding_complete: true,
                ...(!report?.onboarding_complete && selected.some(kind => kind.startsWith("ctc"))
                    ? { model_prepared_kinds: selected }
                    : {}),
            });
            if (mounted.current) {
                setReady(true);
                if (openSettings) onSettings?.();
            }
        } catch (e) {
            setError(backendMessageText(e, lang.backendMessages));
        } finally {
            lock.current = false;
            setBusy(false);
        }
    };
    const cancel = async () => {
        if (lock.current || !job) return;
        lock.current = true;
        leaving.current = true;
        setBusy(true);
        setJob({ ...job, status: "cancelling" });
        try {
            await cancelModels(job);
            await updateSettings({ model_onboarding_complete: true });
            if (mounted.current) setReady(true);
        } catch (e) {
            setError(backendMessageText(e, lang.backendMessages));
        } finally {
            lock.current = false;
            setBusy(false);
        }
    };
    const observeDownload = async (next: JobModel) => {
        if (polling.current) return;
        polling.current = true;
        setError("");
        try {
            const result = await waitForModels(next, () => mounted.current && !leaving.current, setJob);
            if (!result || leaving.current || !mounted.current) return;
            const models = await getModels();
            if (!mounted.current || leaving.current) return;
            if (models.startup_issues.length) {
                showIssues(models);
                if (result.status === "failed") {
                    setError(
                        result.error_message
                            ? backendMessageText(result.error_message, lang.backendMessages)
                            : t.downloadFailed,
                    );
                }
            } else if (result.status === "succeeded") setReady(true);
            else {
                setError(
                    result.error_message
                        ? backendMessageText(result.error_message, lang.backendMessages)
                        : t.downloadFailed,
                );
                setPhase("failed");
            }
        } catch (e) {
            setError(backendMessageText(e, lang.backendMessages));
        } finally {
            polling.current = false;
        }
    };
    const download = async () => {
        if (lock.current || !network) return;
        lock.current = true;
        setBusy(true);
        setError("");
        try {
            await updateSettings({
                ...network,
                model_onboarding_complete: true,
                ...(!report?.onboarding_complete ? { model_prepared_kinds: selected } : {}),
            });
            const next = await manageModels("download", selected);
            setJob(next);
            setPhase("working");
            leaving.current = false;
            lock.current = false;
            setBusy(false);
            await observeDownload(next);
        } catch (e) {
            setError(backendMessageText(e, lang.backendMessages));
        } finally {
            if (!leaving.current) {
                lock.current = false;
                setBusy(false);
            }
        }
    };
    if (ready) return <>{children}</>;
    const active = phase === "environment" || phase === "checking" || phase === "working";
    const progress = job?.progress;
    const stage = phase === "environment"
        ? environmentPhase === "preparing" ? t.preparingEnvironment : t.checkingEnvironment
        : progress?.stage === "downloading"
        ? t.downloading
        : progress?.stage === "verifying_download"
        ? t.verifyingDownload
        : progress?.stage === "checking_external"
        ? t.checkingExternal
        : t.checking;
    const count = progress?.completed;
    const total = progress?.total;
    const retry = () => {
        retryScope.current = phase === "environment_failed" ? "environment" : "models";
        setAttempt(value => value + 1);
    };
    const continueSetup = async (backend?: "llm" | "whisper", skip = false) => {
        if (lock.current) return;
        lock.current = true;
        setBusy(true);
        setError("");
        try {
            await updateSettings(
                phase === "migration"
                    ? {
                        timing_backend_migration_complete: true,
                        auto_timing_v2_options: {
                            ...connection,
                            alignment_backend: backend || connection.alignment_backend,
                            offline: backend === "llm" && connection.alignment_backend !== "llm"
                                ? false
                                : connection.offline,
                        },
                    }
                    : {
                        timing_connection_onboarding_complete: true,
                        ...(!skip ? { auto_timing_v2_options: connection } : {}),
                    },
            );
            retryScope.current = "models";
            setAttempt(value => value + 1);
        } catch (e) {
            setError(backendMessageText(e, lang.backendMessages));
        } finally {
            lock.current = false;
            setBusy(false);
        }
    };
    const size = report?.models.filter(model => selected.includes(model.kind)).reduce(
        (sum, model) => sum + model.download_bytes,
        0,
    );
    return (
        <main className="page-loading startup-gate" aria-busy={active}>
            <div className="startup-content studio-splash-start">
                <StartupMark active={active} />
                <h1>Rolling Pebble</h1>
                {active && (
                    <>
                        <p role="status">{job?.status === "cancelling" ? t.cancelling : stage}</p>
                        {typeof progress?.detail?.kind === "string" && <p>{modelName(progress.detail.kind, lang)}</p>}
                        {total != null && total > 0 && <p>{formatBytes(count)} / {formatBytes(total)}</p>}
                        {error && <MessageText type="error">{error}</MessageText>}
                        {error && (phase === "working" || phase === "checking") && job && !leaving.current && (
                            <Button
                                disabled={busy}
                                onClick={() => void observeDownload(job)}
                            >
                                {t.retry}
                            </Button>
                        )}
                        {phase !== "environment" && (
                            <Button disabled={!job || busy} onClick={() => void cancel()}>
                                {phase === "checking" ? t.skip : lang.ui.cancel}
                            </Button>
                        )}
                    </>
                )}
                {(phase === "failed" || phase === "environment_failed") && (
                    <>
                        <MessageText type="error">{error || t.operationFailed}</MessageText>
                        <DialogActionRow>
                            <Button
                                disabled={busy}
                                onClick={() => phase === "environment_failed" ? setReady(true) : void finish()}
                            >
                                {lang.timingV2.continueApp}
                            </Button>
                            <Button disabled={busy} onClick={retry}>
                                {phase === "environment_failed" ? lang.timingV2.repair : t.retry}
                            </Button>
                        </DialogActionRow>
                    </>
                )}
            </div>
            <Modal
                open={["ask", "configure", "issues", "migration", "connection"].includes(phase)}
                onClose={() => {
                    if (busy) return;
                    if (phase === "migration") {
                        setReady(true);
                        return;
                    }
                    if (phase === "connection") {
                        void continueSetup(undefined, true);
                        return;
                    }
                    if (["ask", "configure", "issues"].includes(phase)) void finish();
                }}
                ariaLabel={t.title}
                modalClassName="confirm-modal"
                exitMs={0}
            >
                <h2>
                    {phase === "migration"
                        ? lang.timingV2.alignmentBackend
                        : phase === "connection"
                        ? lang.timingV2.llmConnection
                        : t.title}
                </h2>
                {phase === "migration" && <p className="confirm-message">{lang.timingV2.backendMigration}</p>}
                {phase === "connection" && (
                    <TimingLLMConnection options={connection} onChange={setConnection} lang={lang} />
                )}
                {phase === "ask" && <p className="confirm-message">{t.ask}</p>}
                {phase === "issues"
                    && report?.startup_issues.map(issue => (
                        <ActionRow
                            key={`${issue.origin}-${issue.kind}`}
                            title={modelName(issue.kind, lang)}
                            description={issue.origin === "external" ? t.external : undefined}
                        >
                            <StatusPill>
                                {issue.reason === "downloading" ? t.downloadFailed : t[issue.status]}
                            </StatusPill>
                        </ActionRow>
                    ))}
                {phase === "configure" && !report?.onboarding_complete && ([
                    ["ctc", "en"],
                    ["ctc-zh", "zh"],
                    ["ctc-mul", "mul"],
                ] as const).map(([kind, language]) => (
                    <CheckRow
                        key={kind}
                        title={lang.autoTimingLanguages[language]}
                        checked={selected.includes(kind)}
                        onChange={checked =>
                            setSelected(old =>
                                checked ? [...old, kind] : old.filter(value => value !== kind)
                            )}
                    />
                ))}
                {phase === "configure" && network && (
                    <ModelDownloadFields value={network} onChange={setNetwork} disabled={busy} />
                )}
                {phase === "configure" && <p>{t.requiredSize}: {formatBytes(size)}</p>}
                {error && <MessageText type="error">{error}</MessageText>}
                {phase === "migration"
                    ? (
                        <DialogActionRow>
                            <Button disabled={busy} onClick={() => void continueSetup(connection.alignment_backend)}>
                                {lang.timingV2.keepBackend}
                            </Button>
                            <Button disabled={busy} tone="primary" onClick={() => void continueSetup("llm")}>
                                {lang.timingV2.switchLLM}
                            </Button>
                        </DialogActionRow>
                    )
                    : phase === "connection"
                    ? (
                        <DialogActionRow>
                            <Button disabled={busy} onClick={() => void continueSetup(undefined, true)}>
                                {t.later}
                            </Button>
                            <Button
                                disabled={busy || !connection.llm_base_url.trim() || !connection.llm_model.trim()}
                                onClick={() => void continueSetup()}
                            >
                                {lang.translation.save}
                            </Button>
                        </DialogActionRow>
                    )
                    : (
                        <DialogActionRow>
                            <Button disabled={busy} onClick={() => void finish()}>{t.later}</Button>
                            {phase === "issues" && report?.startup_issues.some(issue => issue.action === "configure")
                                && <Button disabled={busy} onClick={() => void finish(true)}>{lang.ui.settings}
                                </Button>}
                            {phase === "issues" && report?.startup_issues.some(issue => issue.action === "verify")
                                && <Button disabled={busy} onClick={retry}>{t.retry}</Button>}
                            {(selected.length > 0 || phase === "configure") && (
                                <Button
                                    tone="primary"
                                    disabled={busy || !network
                                        || (!report?.onboarding_complete
                                            && !selected.some(kind => kind.startsWith("ctc")))}
                                    onClick={() => {
                                        if (phase === "configure") void download();
                                        else {
                                            setError("");
                                            setPhase("configure");
                                        }
                                    }}
                                >
                                    {phase === "issues"
                                            && report?.startup_issues.every(issue => issue.status === "corrupt")
                                        ? t.repair
                                        : lang.timingV2.download}
                                </Button>
                            )}
                        </DialogActionRow>
                    )}
            </Modal>
            {active && (
                <progress
                    className="startup-progress"
                    aria-label={stage}
                    max={total ? total : undefined}
                    value={total ? count || 0 : undefined}
                />
            )}
        </main>
    );
}
