import { useEffect, useState } from "react";
import type { Language } from "../../../languages/index.js";
import { backendMessageText } from "../../../shared/api/request.js";
import { saveTimingKey, timingKeyStatus } from "../../../shared/api/timingV2.js";
import { ActionRow, Button, FormGrid, MessageText } from "../../../ui/index.js";

export function TimingLLMKey(
    { baseUrl, lang, disabled, onChanged }: {
        baseUrl: string;
        lang: Language;
        disabled?: boolean;
        onChanged?: () => void;
    },
) {
    const [key, setKey] = useState("");
    const [stored, setStored] = useState(false);
    const [persistent, setPersistent] = useState(true);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    useEffect(() => {
        let current = true;
        setKey("");
        setStored(false);
        setError("");
        const timer = setTimeout(() => {
            if (baseUrl) {
                void timingKeyStatus(baseUrl).then(status => {
                    if (current) {
                        setStored(status.has_key);
                        setPersistent(status.key_persistent);
                    }
                }).catch(() => {});
            }
        }, 300);
        return () => {
            current = false;
            clearTimeout(timer);
        };
    }, [baseUrl]);
    return (
        <>
            <FormGrid>
                <label>
                    {lang.translation.apiKey}
                    <input
                        type="password"
                        autoComplete="off"
                        value={key}
                        disabled={busy || disabled}
                        placeholder={stored ? lang.translation.keyStored : ""}
                        onChange={e => setKey(e.target.value)}
                    />
                </label>
            </FormGrid>
            <ActionRow title={lang.translation.apiKey}>
                <Button
                    disabled={busy || disabled || !baseUrl || (!key && !stored)}
                    onClick={() => {
                        setBusy(true);
                        setError("");
                        void saveTimingKey(baseUrl, key).then(status => {
                            setStored(status.has_key);
                            setPersistent(status.key_persistent);
                            setKey("");
                            onChanged?.();
                        }).catch(e => setError(backendMessageText(e, lang.backendMessages)))
                            .finally(() => setBusy(false));
                    }}
                >
                    {key ? lang.translation.save : lang.translation.clearKey}
                </Button>
            </ActionRow>
            {!persistent && <MessageText>{lang.translation.sessionKey}</MessageText>}
            {error && <MessageText>{error}</MessageText>}
        </>
    );
}
