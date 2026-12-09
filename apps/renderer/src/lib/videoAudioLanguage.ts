/**
 * Session-scoped, video-only audio language override.
 *
 * Kept strictly in memory (never persisted to SQLite/localStorage or sent to
 * session telemetry) so switching a video's audio language:
 *  - affects video playback only (course UI, module content, and quizzes stay in the course language)
 *  - lasts only for the active student's current session
 *  - resets automatically on logout, student switch, course language change, or app restart
 */

interface VideoAudioOverride {
    studentId: string;
    language: string;
}

let sessionVideoAudioOverride: VideoAudioOverride | null = null;

export function getSessionVideoAudioLanguage(studentId: string): string | null {
    if (sessionVideoAudioOverride && sessionVideoAudioOverride.studentId === studentId) {
        return sessionVideoAudioOverride.language;
    }
    return null;
}

export function setSessionVideoAudioLanguage(studentId: string, language: string | null): void {
    if (!language) {
        if (sessionVideoAudioOverride?.studentId === studentId) {
            sessionVideoAudioOverride = null;
        }
        return;
    }
    sessionVideoAudioOverride = { studentId, language };
}

export function clearSessionVideoAudioLanguage(): void {
    sessionVideoAudioOverride = null;
}
