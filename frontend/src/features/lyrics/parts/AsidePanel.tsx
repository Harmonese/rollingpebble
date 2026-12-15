import STRINGS from "#const/strings.json" with { type: "json" };
import { memo, useCallback, useContext } from "react";
import { type LyricsDocumentState, lyricsDocumentSyncedText } from "../../../domain/lyrics/lyricsDocument.js";
import { lrcFileName } from "../../../domain/lyrics/lyricsFileName.js";
import { appContext } from "../../../shared/appContext.js";
import type { PreferenceState as PrefState } from "../../../shared/preferences.js";
import { DownloadSVG, LockSVG } from "../../../ui/icons.js";
import { downloadText } from "../../../utils/textDownload.js";
import { SyncMode } from "../syncMode.js";

export const AsidePanel: React.FC<{
    syncMode: SyncMode;
    setSyncMode: React.Dispatch<React.SetStateAction<SyncMode>>;
    state: LyricsDocumentState;
    prefState: PrefState;
}> = memo(({ syncMode, setSyncMode, state, prefState }) => {
    const { lang } = useContext(appContext);
    const onSyncModeToggle = useCallback(() => {
        setSyncMode((syncMode) => (syncMode === SyncMode.select ? SyncMode.highlight : SyncMode.select));
    }, [setSyncMode]);

    const onDownloadClick = useCallback(() => {
        const text = lyricsDocumentSyncedText(state, prefState, true);
        void downloadText(text, lrcFileName(state.info), lang.ui);
    }, [state, prefState, lang.ui]);

    const mode = syncMode === SyncMode.select ? "select" : "highlight";

    const className = ["aside-button", "syncmode-button", "ripple", "glow ", mode].join(STRINGS.space);

    return (
        <aside className="aside-panel">
            <button className={className} onClick={onSyncModeToggle} aria-label={`${mode} mode`}>
                <LockSVG />
            </button>
            <button
                type="button"
                className="aside-button ripple glow"
                title={lang.ui.downloadLRC}
                onClick={onDownloadClick}
            >
                <DownloadSVG />
            </button>
        </aside>
    );
});

AsidePanel.displayName = AsidePanel.name;
