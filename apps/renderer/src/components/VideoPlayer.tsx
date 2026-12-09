import { useRef, useState, useEffect, useCallback } from 'react';
import { Languages, ChevronDown, Check } from 'lucide-react';
import { ipc } from '../lib/ipc.ts';
import {
    getSessionVideoAudioLanguage,
    setSessionVideoAudioLanguage,
} from '../lib/videoAudioLanguage.ts';

interface SupportedAudioLanguage {
    name: string;
    native: string;
    codes: readonly string[];
}

const SUPPORTED_AUDIO_LANGUAGES: readonly SupportedAudioLanguage[] = [
    { name: 'English', native: 'English', codes: ['eng', 'en'] },
    { name: 'Hindi', native: 'हिन्दी', codes: ['hin', 'hi'] },
    { name: 'Telugu', native: 'తెలుగు', codes: ['tel', 'te'] },
    { name: 'Gujarati', native: 'ગુજરાતી', codes: ['guj', 'gu'] },
    { name: 'Marathi', native: 'मराठी', codes: ['mar', 'mr'] },
    { name: 'Kannada', native: 'ಕನ್ನಡ', codes: ['kan', 'kn'] },
    { name: 'Tamil', native: 'தமிழ்', codes: ['tam', 'ta'] },
];

interface AvailableAudioTrackOption {
    name: string;
    native: string;
    trackIndex: number;
}

function matchSupportedAudioLanguage(trackLang: string, trackLabel: string): SupportedAudioLanguage | null {
    const normLang = (trackLang || '').trim().toLowerCase();
    const normLabel = (trackLabel || '').trim().toLowerCase();

    for (const lang of SUPPORTED_AUDIO_LANGUAGES) {
        const lowerName = lang.name.toLowerCase();
        if (
            lang.codes.includes(normLang) ||
            normLabel.includes(lowerName) ||
            lang.codes.some((code) => code.length === 3 && normLabel.includes(code))
        ) {
            return lang;
        }
    }
    return null;
}

interface VideoPlayerProps {
    src: string;
    lessonId: string;
    studentId: string;
    language?: string;
    initialProgress?: {
        watchedPercentage: number;
        totalWatchDuration: number;
        lastWatchedAt: string;
    };
    onCompleted?: () => void;
    onProgressUpdate?: (percentage: number) => void;
}

// Utility: Merge a new interval [newStart, newEnd] into existing segments
function mergeSegments(existing: [number, number][], newStart: number, newEnd: number): [number, number][] {
    if (newStart >= newEnd) return existing;

    // Round to 1 decimal place to avoid float precision storage bloat
    const roundedStart = Math.round(newStart * 10) / 10;
    const roundedEnd = Math.round(newEnd * 10) / 10;
    if (roundedStart >= roundedEnd) return existing;

    const result: [number, number][] = [...existing, [roundedStart, roundedEnd]];
    result.sort((a, b) => a[0] - b[0]);

    const merged: [number, number][] = [];
    for (const interval of result) {
        if (merged.length === 0) {
            merged.push(interval);
        } else {
            const last = merged[merged.length - 1];
            // Merge adjacent segments within a 0.5s threshold
            if (interval[0] <= last[1] + 0.5) {
                last[1] = Math.max(last[1], interval[1]);
            } else {
                merged.push(interval);
            }
        }
    }
    return merged;
}

// Utility: Sum unique intervals watched and compute percentage
function calculateUniqueWatched(segments: [number, number][], duration: number): number {
    if (duration <= 0) return 0;
    let totalWatched = 0;
    for (const [start, end] of segments) {
        const clampedStart = Math.max(0, start);
        const clampedEnd = Math.min(duration, end);
        if (clampedEnd > clampedStart) {
            totalWatched += (clampedEnd - clampedStart);
        }
    }
    return Math.min(100, Math.round((totalWatched / duration) * 100));
}

export function VideoPlayer({ src, lessonId, studentId, language, initialProgress, onCompleted, onProgressUpdate }: VideoPlayerProps) {
    const videoRef = useRef<HTMLVideoElement>(null);
    const courseLanguage = language || 'English';

    // Core states
    const [isPlaying, setIsPlaying] = useState(false);
    const [playbackRate, setPlaybackRate] = useState(1);
    const [progress, setProgress] = useState(initialProgress?.watchedPercentage || 0);
    const [duration, setDuration] = useState(0);
    const [watchTime, setWatchTime] = useState(initialProgress?.totalWatchDuration || 0);
    const [completed, setCompleted] = useState(false);
    const [toast, setToast] = useState<{ message: string; variant: 'warning' | 'info' } | null>(null);
    const toastTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    // Session-scoped, video-only audio language state
    const [activeAudioLanguage, setActiveAudioLanguage] = useState<string>(
        () => getSessionVideoAudioLanguage(studentId) || courseLanguage
    );
    const [availableAudioLanguages, setAvailableAudioLanguages] = useState<AvailableAudioTrackOption[]>([]);
    const [audioMenuOpen, setAudioMenuOpen] = useState(false);
    const audioMenuRef = useRef<HTMLDivElement>(null);
    const programmaticSeekResetRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    const showToast = (message: string, variant: 'warning' | 'info' = 'warning') => {
        if (toastTimeoutRef.current) {
            clearTimeout(toastTimeoutRef.current);
        }
        setToast({ message, variant });
        toastTimeoutRef.current = setTimeout(() => {
            setToast(null);
        }, 3000);
    };

    // Sync active video audio language if student or course language changes
    useEffect(() => {
        setActiveAudioLanguage(getSessionVideoAudioLanguage(studentId) || courseLanguage);
    }, [studentId, courseLanguage]);

    // Close audio language dropdown when clicking outside or pressing Escape
    useEffect(() => {
        if (!audioMenuOpen) return;

        const handleClickOutside = (event: MouseEvent) => {
            if (audioMenuRef.current && !audioMenuRef.current.contains(event.target as Node)) {
                setAudioMenuOpen(false);
            }
        };
        const handleKeyDown = (event: KeyboardEvent) => {
            if (event.key === 'Escape') {
                setAudioMenuOpen(false);
            }
        };

        document.addEventListener('mousedown', handleClickOutside);
        document.addEventListener('keydown', handleKeyDown);
        return () => {
            document.removeEventListener('mousedown', handleClickOutside);
            document.removeEventListener('keydown', handleKeyDown);
        };
    }, [audioMenuOpen]);

    // Terminate any Picture-in-Picture on component unmount
    useEffect(() => {
        return () => {
            if (typeof document !== 'undefined' && document.pictureInPictureElement) {
                document.exitPictureInPicture().catch(() => { });
            }
            if (toastTimeoutRef.current) {
                clearTimeout(toastTimeoutRef.current);
            }
            if (programmaticSeekResetRef.current) {
                clearTimeout(programmaticSeekResetRef.current);
            }
        };
    }, []);

    // Track selection logic
    const selectAudioTrack = useCallback((requestedLanguage?: string, flushBuffer = false) => {
        const video = videoRef.current;
        if (!video) return;

        const audioTracks = (video as any).audioTracks;
        if (!audioTracks || audioTracks.length === 0) {
            console.warn('[VideoPlayer] audioTracks API not supported or no tracks available');
            setAvailableAudioLanguages([]);
            return;
        }

        // Discover available supported language tracks in this video
        const discoveredByName = new Map<string, AvailableAudioTrackOption>();
        for (let i = 0; i < audioTracks.length; i++) {
            const track = audioTracks[i];
            const matchedLang = matchSupportedAudioLanguage(track.language, track.label);
            if (matchedLang && !discoveredByName.has(matchedLang.name)) {
                discoveredByName.set(matchedLang.name, {
                    name: matchedLang.name,
                    native: matchedLang.native,
                    trackIndex: i,
                });
            }
        }
        const orderedOptions = SUPPORTED_AUDIO_LANGUAGES
            .map((lang) => discoveredByName.get(lang.name))
            .filter((opt): opt is AvailableAudioTrackOption => Boolean(opt));
        setAvailableAudioLanguages(orderedOptions);

        const desiredLanguage = requestedLanguage || activeAudioLanguage || courseLanguage;
        const targetLang = desiredLanguage.toLowerCase();
        console.log(`[VideoPlayer] Selecting audio track for language: ${desiredLanguage} (total tracks: ${audioTracks.length})`);

        let matchedIndex = -1;

        // Try to match track by supported language mapping
        for (let i = 0; i < audioTracks.length; i++) {
            const track = audioTracks[i];
            const matchedLang = matchSupportedAudioLanguage(track.language, track.label);
            console.log(`[VideoPlayer] Track ${i}: id=${track.id}, language=${track.language}, label=${track.label}, enabled=${track.enabled}`);

            if (matchedLang && matchedLang.name.toLowerCase() === targetLang) {
                matchedIndex = i;
                break;
            }
        }

        // Fallback prefix search
        if (matchedIndex === -1 && targetLang.length >= 2) {
            for (let i = 0; i < audioTracks.length; i++) {
                const track = audioTracks[i];
                const trackLang = (track.language || '').toLowerCase();
                const trackLabel = (track.label || '').toLowerCase();
                const prefix = targetLang.substring(0, 3);
                const shortPrefix = targetLang.substring(0, 2);
                if (
                    trackLang.includes(prefix) ||
                    trackLang.includes(shortPrefix) ||
                    trackLabel.includes(prefix) ||
                    trackLabel.includes(shortPrefix)
                ) {
                    matchedIndex = i;
                    break;
                }
            }
        }

        // Fallback default
        if (matchedIndex === -1) {
            console.warn(`[VideoPlayer] No matching track found for ${desiredLanguage}. Falling back to default first track.`);
            matchedIndex = 0;
        }

        // Enable matched track, disable all others
        for (let i = 0; i < audioTracks.length; i++) {
            audioTracks[i].enabled = (i === matchedIndex);
        }
        console.log(`[VideoPlayer] Enabled track index ${matchedIndex} for language ${desiredLanguage}`);

        // Flush Chromium audio buffer so manual mid-playback track switches take effect immediately
        if (flushBuffer && video.readyState >= 2) {
            const wasPlaying = !video.paused;
            const currentPos = video.currentTime;
            if (currentPos > 0.05) {
                isProgrammaticSeek.current = true;
                if (programmaticSeekResetRef.current) {
                    clearTimeout(programmaticSeekResetRef.current);
                }
                video.currentTime = Math.max(0, currentPos - 0.01);
                programmaticSeekResetRef.current = setTimeout(() => {
                    isProgrammaticSeek.current = false;
                }, 300);
                if (wasPlaying) {
                    video.play().catch(() => { });
                }
            }
        }
    }, [activeAudioLanguage, courseLanguage]);

    const handleVideoAudioLanguageSelect = (langName: string) => {
        setAudioMenuOpen(false);
        if (langName.toLowerCase() === activeAudioLanguage.toLowerCase()) {
            return;
        }

        setActiveAudioLanguage(langName);
        setSessionVideoAudioLanguage(
            studentId,
            langName.toLowerCase() === courseLanguage.toLowerCase() ? null : langName
        );
        selectAudioTrack(langName, true);
        showToast(
            langName.toLowerCase() === courseLanguage.toLowerCase()
                ? `Video audio set to ${langName} (course language)`
                : `Video audio switched to ${langName} (this session only)`,
            'info'
        );
    };

    // Keep track selection active when active audio language or video duration changes
    useEffect(() => {
        selectAudioTrack();
    }, [selectAudioTrack, duration]);

    // Refs for timeline tracking and throttling
    const watchedSegmentsRef = useRef<[number, number][]>([]);
    const lastTimeRef = useRef<number>(0);
    const isProgrammaticSeek = useRef<boolean>(false);
    const lastRealTimeRef = useRef<number>(0);
    const accumulatedDurationRef = useRef<number>(0);

    // Avoid stale closures in effects/listeners
    const durationRef = useRef(0);
    const completedRef = useRef(false);
    const isPlayingRef = useRef(false);

    useEffect(() => { durationRef.current = duration; }, [duration]);
    useEffect(() => { completedRef.current = completed; }, [completed]);
    useEffect(() => { isPlayingRef.current = isPlaying; }, [isPlaying]);

    // Load initial states and metadata
    useEffect(() => {
        let active = true;

        async function initPlayer() {
            try {
                // 1. Fetch metadata duration directly from file
                const meta = await ipc.getVideoMetadata(src.replace('media://', ''));
                if (!active) return;

                let resolvedDuration = meta ? meta.duration : 0;
                if (resolvedDuration > 0) {
                    setDuration(resolvedDuration);
                }

                // 2. Fetch progress from SQLite
                const prog = await ipc.getVideoProgress(studentId, lessonId);
                if (!active) return;

                if (prog) {
                    const segments = prog.watchedSegments || [];
                    watchedSegmentsRef.current = segments;

                    const lastPos = prog.lastPosition || 0;
                    lastTimeRef.current = lastPos;

                    const isCompleted = prog.completed || (prog.watchedPercentage >= 95);
                    setCompleted(isCompleted);
                    setWatchTime(prog.totalWatchDuration || 0);
                    setProgress(prog.watchedPercentage || 0);

                    // Resume to last position if not completed
                    if (videoRef.current) {
                        if (isCompleted) {
                            videoRef.current.currentTime = 0;
                            lastTimeRef.current = 0;
                        } else {
                            isProgrammaticSeek.current = true;
                            videoRef.current.currentTime = lastPos;
                            lastTimeRef.current = lastPos;
                        }
                    }
                }
            } catch (err) {
                console.error('[VideoPlayer] Init error:', err);
            }
        }

        initPlayer();

        return () => {
            active = false;
        };
    }, [src, lessonId, studentId]);

    // Save progress helper
    const saveProgress = async (finalPosition?: number) => {
        const videoDuration = durationRef.current;
        if (videoDuration <= 0) return;

        const currentPos = finalPosition !== undefined ? finalPosition : (videoRef.current ? videoRef.current.currentTime : lastTimeRef.current);
        const roundedPos = Math.round(currentPos * 10) / 10;
        const roundedDurationToAdd = Math.round(accumulatedDurationRef.current);

        // Calculate final percentage and completion
        const pct = calculateUniqueWatched(watchedSegmentsRef.current, videoDuration);
        const isCompleted = completedRef.current || pct >= 95;

        try {
            await ipc.updateVideoProgress(
                studentId,
                lessonId,
                pct,
                roundedDurationToAdd,
                watchedSegmentsRef.current,
                roundedPos,
                isCompleted
            );

            // Reset accumulated duration only on successful save
            accumulatedDurationRef.current = 0;

            if (isCompleted && !completedRef.current) {
                setCompleted(true);
                if (onCompleted) {
                    onCompleted();
                }
            }

            setWatchTime(prev => prev + roundedDurationToAdd);
            setProgress(pct);
            if (onProgressUpdate) onProgressUpdate(pct);
        } catch (error) {
            console.error('[VideoPlayer] Failed to save progress:', error);
        }
    };

    // Auto-save on unmount and page unload
    useEffect(() => {
        const handleBeforeUnload = () => {
            if (isPlayingRef.current && durationRef.current > 0) {
                saveProgress();
            }
        };
        window.addEventListener('beforeunload', handleBeforeUnload);

        return () => {
            window.removeEventListener('beforeunload', handleBeforeUnload);
            if (durationRef.current > 0) {
                saveProgress();
            }
        };
    }, [studentId, lessonId]);

    const handleLoadedMetadata = () => {
        if (!videoRef.current) return;
        const videoDuration = videoRef.current.duration;
        setDuration(videoDuration);

        // Switch audio track
        selectAudioTrack();

        // Seek to last position if not completed
        if (!completedRef.current && lastTimeRef.current > 0) {
            isProgrammaticSeek.current = true;
            videoRef.current.currentTime = lastTimeRef.current;
        }
    };

    const handleTimeUpdate = () => {
        if (!videoRef.current) return;

        const currentTime = videoRef.current.currentTime;
        const videoDuration = videoRef.current.duration || durationRef.current;
        if (videoDuration <= 0) return;

        // If currently seeking, skip tracking segments
        if (videoRef.current.seeking) {
            return;
        }

        // Track played segment
        if (isPlayingRef.current && currentTime > lastTimeRef.current) {
            const newSegments = mergeSegments(watchedSegmentsRef.current, lastTimeRef.current, currentTime);
            watchedSegmentsRef.current = newSegments;

            const pct = calculateUniqueWatched(newSegments, videoDuration);
            setProgress(pct);
            if (onProgressUpdate) onProgressUpdate(pct);

            // Accumulate real-watch seconds (scaled for real play)
            const now = Date.now();
            if (lastRealTimeRef.current > 0) {
                const elapsedSeconds = (now - lastRealTimeRef.current) / 1000;
                // Protect against clock adjustments or huge ticks (sleep/resume)
                if (elapsedSeconds > 0 && elapsedSeconds < 10) {
                    accumulatedDurationRef.current += elapsedSeconds;
                }
            }
            lastRealTimeRef.current = now;

            // Auto-save every 5 seconds of active watch time
            if (accumulatedDurationRef.current >= 5) {
                saveProgress();
            }

            // Check completion threshold
            if (pct >= 95 && !completedRef.current) {
                setCompleted(true);
                saveProgress();
            }
        } else if (isPlayingRef.current) {
            lastRealTimeRef.current = Date.now();
        }

        lastTimeRef.current = currentTime;
    };

    const handleSeeking = () => {
        if (!videoRef.current) return;
        if (isProgrammaticSeek.current) {
            isProgrammaticSeek.current = false;
            if (programmaticSeekResetRef.current) {
                clearTimeout(programmaticSeekResetRef.current);
                programmaticSeekResetRef.current = null;
            }
            return;
        }

        ipc.recordSeek(lessonId);

        const targetTime = videoRef.current.currentTime;
        const isSeekingForward = targetTime > lastTimeRef.current;

        if (isSeekingForward) {
            // Seek is allowed only if target position is within watched segments or a tiny playback drift
            const isAllowed = targetTime <= lastTimeRef.current + 2.0 ||
                watchedSegmentsRef.current.some(([start, end]) => targetTime >= start && targetTime <= end + 1.0);

            if (!isAllowed) {
                // Reject the seek by snapping back
                isProgrammaticSeek.current = true;
                videoRef.current.currentTime = lastTimeRef.current;
                showToast("You cannot skip forward to unwatched parts");
            }
        }
    };

    const handleSeeked = () => {
        if (!videoRef.current) return;
        lastTimeRef.current = videoRef.current.currentTime;
    };

    const togglePlay = () => {
        if (videoRef.current) {
            if (isPlaying) {
                videoRef.current.pause();
            } else {
                videoRef.current.play();
            }
            setIsPlaying(!isPlaying);
        }
    };

    const handlePlay = () => {
        setIsPlaying(true);
        lastRealTimeRef.current = Date.now();
        if (videoRef.current) {
            videoRef.current.playbackRate = playbackRate;
        }
    };

    const handleSpeedChange = (rate: number) => {
        setPlaybackRate(rate);
        if (videoRef.current) {
            videoRef.current.playbackRate = rate;
        }
        ipc.recordSpeed(rate, lessonId).catch(() => { });
    };

    const handlePause = () => {
        setIsPlaying(false);
        saveProgress();
        ipc.recordPause(lessonId);
    };

    const handleEnded = async () => {
        setIsPlaying(false);
        setCompleted(true);
        const finalDuration = durationRef.current || (videoRef.current ? videoRef.current.duration : 0);
        try {
            await ipc.updateVideoProgress(
                studentId,
                lessonId,
                100,
                Math.round(accumulatedDurationRef.current),
                watchedSegmentsRef.current,
                finalDuration,
                true
            );
            accumulatedDurationRef.current = 0;
            setProgress(100);
            if (onCompleted) {
                onCompleted();
            }
        } catch (err) {
            console.error('[VideoPlayer] handleEnded save error:', err);
            saveProgress(finalDuration);
        }
    };

    return (
        <div style={{ width: '100%', position: 'relative' }}>
            <div className="neo-flat" style={{
                width: '100%',
                aspectRatio: '16/9',
                maxHeight: '80vh',
                backgroundColor: '#000',
                overflow: 'hidden',
                display: 'flex',
                justifyContent: 'center',
                alignItems: 'center',
                position: 'relative'
            }}>
                {toast && (
                    <div style={{
                        position: 'absolute',
                        top: '20px',
                        left: '50%',
                        transform: 'translateX(-50%)',
                        backgroundColor: toast.variant === 'info' ? '#141210' : '#ef476f',
                        color: 'white',
                        padding: '8px 16px',
                        border: '2.5px solid #141210',
                        borderRadius: '12px',
                        boxShadow: toast.variant === 'info' ? '4px 4px 0 #FFD166' : '4px 4px 0 #141210',
                        fontWeight: 700,
                        zIndex: 10,
                        textAlign: 'center',
                        fontSize: '15px'
                    }}>
                        {toast.message}
                    </div>
                )}
                <video
                    ref={videoRef}
                    src={src}
                    style={{
                        maxWidth: '100%',
                        maxHeight: '100%',
                        width: 'auto',
                        height: 'auto',
                        display: 'block'
                    }}
                    controls
                    controlsList="nodownload noplaybackrate nopictureinpicture"
                    disablePictureInPicture={true}
                    onContextMenu={(e) => e.preventDefault()}
                    onLoadedMetadata={handleLoadedMetadata}
                    onTimeUpdate={handleTimeUpdate}
                    onSeeking={handleSeeking}
                    onSeeked={handleSeeked}
                    onPlay={handlePlay}
                    onPause={handlePause}
                    onEnded={handleEnded}
                >
                    Your browser does not support the video tag.
                </video>
            </div>

            <div className="neo-flat" style={{
                marginTop: 20,
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                flexWrap: 'wrap',
                gap: 16,
                padding: '12px 20px',
                backgroundColor: '#FFFFFF',
            }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
                    <span className="neo-chip" style={{
                        backgroundColor: completed ? '#3FB873' : '#4ECDC4',
                        color: completed ? '#fff' : '#141210',
                        textTransform: 'uppercase',
                        fontSize: 14,
                        padding: '6px 14px'
                    }}>
                        {completed ? '✓ Completed' : `${progress}% Watched`}
                    </span>
                    <span style={{ fontSize: 15, color: '#6E6A64', fontWeight: 600 }}>
                        Time spent: {(() => {
                            const mins = Math.floor(watchTime / 60);
                            const secs = watchTime % 60;
                            return mins > 0 ? `${mins}m ${secs}s` : `${secs}s`;
                        })()}
                    </span>
                </div>

                <div style={{ display: 'flex', gap: 16, alignItems: 'center', flexWrap: 'wrap' }}>
                    {availableAudioLanguages.length > 1 && (
                        <div ref={audioMenuRef} style={{ position: 'relative', display: 'flex', alignItems: 'center', gap: 8 }}>
                            <span style={{ fontSize: 14, fontWeight: 700, color: '#141210' }}>Audio:</span>
                            <button
                                type="button"
                                onClick={() => setAudioMenuOpen((prev) => !prev)}
                                className="neo-btn"
                                aria-haspopup="listbox"
                                aria-expanded={audioMenuOpen}
                                title="Switch video audio language for this session only"
                                style={{
                                    cursor: 'pointer',
                                    padding: '4px 10px',
                                    fontSize: '13px',
                                    fontWeight: 700,
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: 6,
                                    backgroundColor:
                                        activeAudioLanguage.toLowerCase() !== courseLanguage.toLowerCase()
                                            ? '#FFD166'
                                            : '#FFFFFF',
                                    color: '#141210',
                                    border: '2px solid #141210',
                                    borderRadius: '8px',
                                    boxShadow: audioMenuOpen ? '2px 2px 0 #141210' : 'none',
                                    transition: 'all 0.1s ease',
                                }}
                            >
                                <Languages size={15} strokeWidth={2.25} />
                                <span>{activeAudioLanguage}</span>
                                <ChevronDown size={14} strokeWidth={2.5} />
                            </button>

                            {audioMenuOpen && (
                                <div
                                    role="listbox"
                                    aria-label="Video audio language"
                                    style={{
                                        position: 'absolute',
                                        bottom: 'calc(100% + 8px)',
                                        right: 0,
                                        minWidth: 230,
                                        backgroundColor: '#FFFFFF',
                                        border: '2.5px solid #141210',
                                        borderRadius: '12px',
                                        boxShadow: '4px 4px 0 #141210',
                                        zIndex: 30,
                                        overflow: 'hidden',
                                    }}
                                >
                                    <div style={{
                                        padding: '8px 12px',
                                        borderBottom: '2px solid #141210',
                                        backgroundColor: '#FFF8E7',
                                        fontSize: 12,
                                        fontWeight: 700,
                                        color: '#141210',
                                    }}>
                                        Video Audio Language
                                    </div>
                                    <div style={{ maxHeight: 260, overflowY: 'auto', padding: '4px 0' }}>
                                        {availableAudioLanguages.map((langOpt) => {
                                            const isSelected = langOpt.name.toLowerCase() === activeAudioLanguage.toLowerCase();
                                            const isCourseDefault = langOpt.name.toLowerCase() === courseLanguage.toLowerCase();
                                            return (
                                                <button
                                                    key={langOpt.name}
                                                    type="button"
                                                    role="option"
                                                    aria-selected={isSelected}
                                                    onClick={() => handleVideoAudioLanguageSelect(langOpt.name)}
                                                    style={{
                                                        width: '100%',
                                                        display: 'flex',
                                                        alignItems: 'center',
                                                        justifyContent: 'space-between',
                                                        gap: 10,
                                                        padding: '8px 12px',
                                                        backgroundColor: isSelected ? '#FFD166' : 'transparent',
                                                        border: 'none',
                                                        cursor: 'pointer',
                                                        textAlign: 'left',
                                                        fontFamily: 'inherit',
                                                        color: '#141210',
                                                    }}
                                                >
                                                    <span style={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
                                                        <span style={{ fontSize: 13, fontWeight: 700 }}>
                                                            {langOpt.name}
                                                            {isCourseDefault && (
                                                                <span style={{
                                                                    marginLeft: 6,
                                                                    fontSize: 11,
                                                                    fontWeight: 600,
                                                                    color: '#6E6A64',
                                                                }}>
                                                                    (Course)
                                                                </span>
                                                            )}
                                                        </span>
                                                        {langOpt.native !== langOpt.name && (
                                                            <span style={{ fontSize: 11, color: '#6E6A64', fontWeight: 600 }}>
                                                                {langOpt.native}
                                                            </span>
                                                        )}
                                                    </span>
                                                    {isSelected && <Check size={15} strokeWidth={2.75} />}
                                                </button>
                                            );
                                        })}
                                    </div>
                                    <div style={{
                                        padding: '7px 12px',
                                        borderTop: '1.5px solid #E5E0D8',
                                        backgroundColor: '#FAF8F5',
                                        fontSize: 11,
                                        fontWeight: 600,
                                        color: '#6E6A64',
                                    }}>
                                        Videos only for this session. Resets on logout.
                                    </div>
                                </div>
                            )}
                        </div>
                    )}

                    <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                        <span style={{ fontSize: 14, fontWeight: 700, color: '#141210' }}>Playback Speed:</span>
                        {[1, 1.25, 1.5, 2].map((speed) => (
                            <button
                                key={speed}
                                onClick={() => handleSpeedChange(speed)}
                                className="neo-btn"
                                style={{
                                    cursor: 'pointer',
                                    padding: '4px 10px',
                                    fontSize: '13px',
                                    fontWeight: 700,
                                    backgroundColor: playbackRate === speed ? '#FFD166' : '#FFFFFF',
                                    color: '#141210',
                                    border: '2px solid #141210',
                                    borderRadius: '8px',
                                    boxShadow: playbackRate === speed ? '2px 2px 0 #141210' : 'none',
                                    transform: playbackRate === speed ? 'translate(-1px, -1px)' : 'none',
                                    transition: 'all 0.1s ease'
                                }}
                            >
                                {speed}x
                            </button>
                        ))}
                    </div>
                </div>
            </div>
        </div>
    );
}

export default VideoPlayer;
