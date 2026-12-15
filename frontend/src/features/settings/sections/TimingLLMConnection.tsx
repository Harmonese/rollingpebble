import { useEffect, useRef, useState } from "react";
import type { Language } from "../../../languages/index.js";
import { backendMessageText } from "../../../shared/api/request.js";
import {
    cancelTimingConnectionTest,
    getTimingConnectionTest,
    startTimingConnectionTest,
    type TimingOptions,
} from "../../../shared/api/timingV2.js";
import { ActionRow, Button, FormGrid, TaskStatus } from "../../../ui/index.js";
import { TimingLLMKey } from "./TimingLLMKey.js";

export function TimingLLMConnection(
    { options, onChange, lang }: { options: TimingOptions; onChange: (options: TimingOptions) => void; lang: Language },
) {
    const [status, setStatus] = useState("");
    const [error, setError] = useState("");
    const [busy, setBusy] = useState(false);
    const task = useRef<string | null>(null);
    useEffect(() => {
        setBusy(false);
        setStatus("");
        setError("");
        return () => {
            const id = task.current;
            task.current = null;
            if (id) void cancelTimingConnectionTest(id).catch(() => {});
        };
    }, [options.llm_base_url, options.llm_model]);
    const test = async () => {
        if (task.current) return;
        const id = crypto.randomUUID();
        task.current = id;
        setBusy(true);
        setError("");
        setStatus(lang.translation.connecting);
        try {
            let job = await startTimingConnectionTest(id, options.llm_base_url, options.llm_model);
            if (task.current !== id) {
                await cancelTimingConnectionTest(id);
                return;
            }
            while (task.current === id && job.status === "running") {
                await new Promise(resolve => setTimeout(resolve, 400));
                if (task.current === id) job = await getTimingConnectionTest(id);
            }
            if (task.current !== id) return;
            setStatus(
                job.status === "succeeded"
                    ? lang.translation.connected
                    : job.status === "failed"
                    ? lang.timingV2.failed
                    : lang.timingV2.cancelled,
            );
            if (job.error) setError(backendMessageText({ code: job.error }, lang.backendMessages));
        } catch (e) {
            if (task.current === id) setError(backendMessageText(e, lang.backendMessages));
            await cancelTimingConnectionTest(id).catch(() => {});
        } finally {
            if (task.current === id) task.current = null;
            setBusy(false);
        }
    };
    return (
        <>
            <FormGrid columns={2}>
                <label>
                    {lang.translation.baseUrl}
                    <input
                        type="url"
                        disabled={busy}
                        value={options.llm_base_url}
                        onChange={e => onChange({ ...options, llm_base_url: e.target.value })}
                    />
                </label>
                <label>
                    {lang.translation.model}
                    <input
                        disabled={busy}
                        value={options.llm_model}
                        onChange={e => onChange({ ...options, llm_model: e.target.value })}
                    />
                </label>
                <label>
                    {lang.timingV2.llmTimeout}
                    <input
                        type="number"
                        min={1}
                        max={1800}
                        value={options.llm_timeout}
                        onChange={e =>
                            onChange({
                                ...options,
                                llm_timeout: Math.max(1, Math.min(1800, Math.round(Number(e.target.value) || 300))),
                            })}
                    />
                </label>
            </FormGrid>
            <TimingLLMKey
                key={options.llm_base_url}
                baseUrl={options.llm_base_url}
                lang={lang}
                disabled={busy}
                onChanged={() => {
                    setStatus("");
                    setError("");
                }}
            />
            <ActionRow title={lang.translation.test}>
                <Button
                    title={lang.translation.testHint}
                    disabled={busy || !options.llm_base_url || !options.llm_model}
                    onClick={() => void test()}
                >
                    {lang.translation.test}
                </Button>
            </ActionRow>
            {status && (
                <TaskStatus title={lang.translation.test} active={busy} summary={status} error={error}>
                    {busy && (
                        <Button
                            onClick={() => {
                                if (task.current) void cancelTimingConnectionTest(task.current).catch(() => {});
                            }}
                        >
                            {lang.ui.cancel}
                        </Button>
                    )}
                </TaskStatus>
            )}
        </>
    );
}
