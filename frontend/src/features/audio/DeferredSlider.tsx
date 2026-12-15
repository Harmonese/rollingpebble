import { useEffect, useRef, useState } from "react";

const rangeKeys = new Set(["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown"]);

/** External transport gestures preview locally and commit one final command. */
export function DeferredSlider({ name, min, max, value, disabled, sourceKey, currentSource, canCommit, commit }: {
    name: string;
    min: number;
    max: number;
    value: number;
    disabled: boolean;
    sourceKey: string;
    currentSource: () => string;
    canCommit: () => boolean;
    commit: (value: number) => Promise<boolean> | void;
}) {
    const [draft, setDraft] = useState<number | null>(null);
    const gesture = useRef<{ value: number; pointer: boolean }>();
    const pending = useRef(false);
    const revision = useRef(0);
    const cancel = () => {
        revision.current++;
        gesture.current = undefined;
        pending.current = false;
        setDraft(null);
    };
    useEffect(cancel, [sourceKey]);
    useEffect(() => {
        if (disabled && !pending.current) cancel();
    }, [disabled]);
    const finish = () => {
        const next = gesture.current;
        gesture.current = undefined;
        if (!next) return;
        if (disabled || !canCommit() || currentSource() !== sourceKey) {
            cancel();
            return;
        }
        const token = ++revision.current;
        pending.current = true;
        setDraft(next.value);
        // Keep the preview until the transport has confirmed or rejected the command.
        void (async () => {
            try {
                await Promise.resolve();
                if (token !== revision.current || currentSource() !== sourceKey) return;
                await commit(Math.min(max, Math.max(min, next.value)));
            } catch {
                /* The transport owns error presentation. */
            } finally {
                if (token === revision.current) cancel();
            }
        })();
    };
    const point = (event: React.PointerEvent<HTMLInputElement>) => {
        const rect = event.currentTarget.getBoundingClientRect();
        const thumb = 16;
        const fraction = Math.min(
            1,
            Math.max(0, (event.clientX - rect.left - thumb / 2) / Math.max(1, rect.width - thumb)),
        );
        const next = min + fraction * (max - min);
        gesture.current = { value: next, pointer: true };
        setDraft(next);
    };
    const shown = draft ?? value;
    return (
        <div className={`slider ${name}-slider`}>
            <progress value={(shown - min) / (max - min || 1)} />
            <input
                type="range"
                className={name}
                aria-label={name}
                min={min}
                max={max}
                step="any"
                value={shown}
                disabled={disabled}
                onPointerDown={event => {
                    if (disabled || pending.current) return;
                    event.preventDefault();
                    event.currentTarget.focus({ preventScroll: true });
                    event.currentTarget.setPointerCapture(event.pointerId);
                    point(event);
                }}
                onPointerMove={event => {
                    if (gesture.current?.pointer) point(event);
                }}
                onPointerUp={event => {
                    if (gesture.current?.pointer) {
                        point(event);
                        finish();
                    }
                }}
                onInput={event => {
                    if (pending.current || gesture.current?.pointer) return;
                    const next = Number(event.currentTarget.value);
                    gesture.current = { value: next, pointer: false };
                    setDraft(next);
                }}
                onPointerCancel={() => {
                    if (gesture.current) cancel();
                }}
                onLostPointerCapture={() => {
                    if (gesture.current?.pointer) cancel();
                }}
                onKeyDown={event => {
                    if (event.key === "Escape") {
                        event.preventDefault();
                        if (!pending.current) cancel();
                    } else if (rangeKeys.has(event.key) && !gesture.current && !pending.current) {
                        gesture.current = {
                            value,
                            pointer: false,
                        };
                    }
                }}
                onKeyUp={event => {
                    if (rangeKeys.has(event.key)) finish();
                }}
                onBlur={() => {
                    if (gesture.current?.pointer) cancel();
                    else finish();
                }}
            />
        </div>
    );
}
