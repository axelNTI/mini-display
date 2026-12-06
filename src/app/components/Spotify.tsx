import { useCallback, useEffect, useRef, useState } from "react";
import useSpotifySession from "../hooks/useSpotifySession";

interface SpotifyPlaybackState {
  is_playing: boolean;
  item: {
    id: string | null;
    name: string;
    duration_ms: number;
    album: { images: { url: string }[] };
    artists: { name: string }[];
  } | null;
  progress_ms: number;
  shuffle_state: boolean;
  repeat_state: "off" | "context" | "track";
}

const formatTime = (milliseconds: number) => {
  const totalSeconds = Math.floor(milliseconds / 1000);
  return `${Math.floor(totalSeconds / 60)}:${String(totalSeconds % 60).padStart(2, "0")}`;
};

export default function Spotify() {
  const [playerState, setPlayerState] = useState<SpotifyPlaybackState | null>(null);
  const [progress, setProgress] = useState(0);
  const [syncedAt, setSyncedAt] = useState(Date.now());
  const [seeking, setSeeking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { tokens, refreshTokens, reauthorize } = useSpotifySession();
  const tokensRef = useRef(tokens);
  tokensRef.current = tokens;
  const playbackRef = useRef({ playerState, progress, syncedAt });
  playbackRef.current = { playerState, progress, syncedAt };

  const spotifyRequest = useCallback(
    async (url: string, method: "GET" | "PUT" | "POST") => {
      const send = (token: string) =>
        fetch(url, {
          method,
          headers: { Authorization: `Bearer ${token}` },
        });

      const accessToken = tokensRef.current?.access_token;
      if (!accessToken) throw new Error("Spotify session is not available");

      let response = await send(accessToken);
      if (response.status === 401) {
        const updatedTokens = await refreshTokens().catch(() => reauthorize());
        tokensRef.current = updatedTokens;
        response = await send(updatedTokens.access_token);
        if (response.status === 401) {
          const reauthorizedTokens = await reauthorize();
          tokensRef.current = reauthorizedTokens;
          response = await send(reauthorizedTokens.access_token);
        }
      }
      return response;
    },
    [refreshTokens, reauthorize],
  );

  const resetRepeatedTrackProgress = useCallback(() => {
    const currentState = playbackRef.current.playerState;
    if (!currentState?.item || !currentState.is_playing || currentState.repeat_state !== "track") return;

    const now = Date.now();
    const restartedState = { ...currentState, progress_ms: 0 };
    playbackRef.current = { playerState: restartedState, progress: 0, syncedAt: now };
    setPlayerState(restartedState);
    setProgress(0);
    setSyncedAt(now);
  }, []);

  useEffect(() => {
    if (!tokens) return;

    let active = true;
    let endTimeout: ReturnType<typeof setTimeout> | undefined;
    let endCheckRetries = 0;
    let requestPending = false;
    const updatePlayer = async (endCheck = false) => {
      if (requestPending) return;
      requestPending = true;

      try {
        const response = await spotifyRequest("https://api.spotify.com/v1/me/player", "GET");
        if (response.status === 204) {
          if (active) setPlayerState(null);
          if (active && endCheck && endCheckRetries < 8) {
            endCheckRetries += 1;
            endTimeout = setTimeout(() => void updatePlayer(true), 500);
          }
          return;
        }
        if (!response.ok) throw new Error(`Spotify playback request failed (${response.status})`);
        const data = (await response.json()) as SpotifyPlaybackState;
        if (active) {
          const previous = playbackRef.current;
          const sameTrack =
            data.item &&
            previous.playerState?.item &&
            ((data.item.id !== null && data.item.id === previous.playerState.item.id) ||
              (data.item.id === null &&
                previous.playerState.item.id === null &&
                data.item.name === previous.playerState.item.name &&
                data.item.duration_ms === previous.playerState.item.duration_ms));
          const repeatedTrack =
            data.item &&
            sameTrack &&
            data.repeat_state === "track" &&
            previous.progress >= data.item.duration_ms - 5000 &&
            data.progress_ms < previous.progress - 3000;
          const currentProgress =
            sameTrack && !repeatedTrack && data.is_playing && previous.playerState?.is_playing
              ? Math.max(data.progress_ms, previous.progress)
              : data.progress_ms;
          const currentState = currentProgress === data.progress_ms ? data : { ...data, progress_ms: currentProgress };
          const now = Date.now();
          playbackRef.current = { playerState: currentState, progress: currentProgress, syncedAt: now };
          setPlayerState(currentState);
          setProgress(currentProgress);
          setSyncedAt(now);
          setError(null);
          if (data.is_playing && data.item) {
            const remaining = data.item.duration_ms - currentProgress;
            if (endTimeout) clearTimeout(endTimeout);
            if (remaining <= 0) {
              if (data.repeat_state === "track") {
                resetRepeatedTrackProgress();
                endCheckRetries = 0;
                endTimeout = setTimeout(() => void updatePlayer(true), 250);
              } else if (endCheckRetries < 8) {
                endCheckRetries += 1;
                endTimeout = setTimeout(() => void updatePlayer(true), 500);
              }
            } else {
              endCheckRetries = 0;
              const delay =
                data.repeat_state === "track"
                  ? remaining > 2500
                    ? remaining - 2500
                    : remaining > 1000
                      ? 500
                      : remaining
                  : remaining > 6000
                    ? remaining - 5000
                    : 1000;
              endTimeout = setTimeout(() => {
                if (data.repeat_state === "track" && remaining <= 1000) resetRepeatedTrackProgress();
                void updatePlayer(true);
              }, delay);
            }
          }
        }
      } catch (requestError) {
        if (active) {
          setError(requestError instanceof Error ? requestError.message : "Could not load Spotify playback");
          if (endCheck && endCheckRetries < 8) {
            endCheckRetries += 1;
            endTimeout = setTimeout(() => void updatePlayer(true), 500);
          }
        }
      } finally {
        requestPending = false;
      }
    };

    void updatePlayer();
    const interval = setInterval(() => void updatePlayer(), 5000);
    return () => {
      active = false;
      clearInterval(interval);
      if (endTimeout) clearTimeout(endTimeout);
    };
  }, [tokens, spotifyRequest, resetRepeatedTrackProgress]);

  useEffect(() => {
    if (!playerState?.is_playing || seeking) return;
    const interval = setInterval(() => {
      setProgress(Math.min(playerState.progress_ms + Date.now() - syncedAt, playerState.item?.duration_ms ?? Infinity));
    }, 250);
    return () => clearInterval(interval);
  }, [playerState, seeking, syncedAt]);

  const control = async (
    path: string,
    method: "PUT" | "POST",
    query = "",
    updateState?: (state: SpotifyPlaybackState) => SpotifyPlaybackState,
  ) => {
    if (!tokens) return false;
    const previousState = playbackRef.current.playerState;
    if (updateState && previousState) {
      const currentProgress = playbackRef.current.progress;
      const now = Date.now();
      const optimisticState = { ...updateState(previousState), progress_ms: currentProgress };
      playbackRef.current = { playerState: optimisticState, progress: currentProgress, syncedAt: now };
      setPlayerState(optimisticState);
      setProgress(currentProgress);
      setSyncedAt(now);
    }
    setError(null);
    try {
      const response = await spotifyRequest(`https://api.spotify.com/v1/me/player/${path}${query}`, method);
      if (!response.ok) throw new Error(`Spotify playback control failed (${response.status})`);
      if (path === "next" || path === "previous") {
        const previousTrack = playerState?.item;
        const previousProgress = progress;
        const attempts = path === "next" || path === "previous" ? 6 : 1;
        for (let attempt = 0; attempt < attempts; attempt++) {
          const current = await spotifyRequest("https://api.spotify.com/v1/me/player", "GET");
          if (current.status === 204) {
            setPlayerState(null);
          } else {
            if (!current.ok) throw new Error(`Spotify playback request failed (${current.status})`);
            const data = (await current.json()) as SpotifyPlaybackState;
            setPlayerState(data);
            setProgress(data.progress_ms);
            setSyncedAt(Date.now());

            const trackChanged = data.item?.id !== previousTrack?.id || data.item?.name !== previousTrack?.name;
            const restarted = data.progress_ms + 1000 < previousProgress;
            if (attempts === 1 || trackChanged || restarted) break;
          }

          if (attempt + 1 < attempts) {
            await new Promise((resolve) => setTimeout(resolve, 250));
          }
        }
      }
      return true;
    } catch (requestError) {
      if (updateState && previousState) {
        const now = Date.now();
        const restoredState = { ...previousState, progress_ms: playbackRef.current.progress };
        playbackRef.current = { ...playbackRef.current, playerState: restoredState, syncedAt: now };
        setPlayerState(restoredState);
        setSyncedAt(now);
      }
      setError(requestError instanceof Error ? requestError.message : "Spotify playback control failed");
      return false;
    }
  };

  const seek = async (position: number) => {
    const seekSucceeded = await control("seek", "PUT", `?position_ms=${Math.round(position)}`);
    if (seekSucceeded) {
      setPlayerState((current) => (current ? { ...current, progress_ms: position } : current));
      setProgress(position);
      setSyncedAt(Date.now());
    } else {
      setProgress(playerState?.progress_ms ?? 0);
    }
    setSeeking(false);
    return seekSucceeded;
  };

  const rewind = async () => {
    if (progress <= 3000) {
      await control("previous", "POST");
      return;
    }

    if ((await seek(0)) && !playerState?.is_playing) {
      await control("play", "PUT", "", (state) => ({ ...state, is_playing: true }));
    }
  };

  const duration = playerState?.item?.duration_ms ?? 0;
  const displayedProgress = Math.min(progress, duration);

  return (
    <div className="transparent rd-4 flex h-full min-h-0 flex-col gap-5 p-6 text-white">
      {playerState?.item ? (
        <>
          <div className="flex min-h-0 flex-1 items-center justify-center">
            <img
              src={playerState.item.album.images[0]?.url}
              alt={`${playerState.item.name} album cover`}
              className="max-h-full max-w-full rounded-xl object-contain shadow-2xl"
            />
          </div>
          <div className="min-w-0 text-center">
            <p className="truncate text-2xl font-semibold">{playerState.item.name}</p>
            <p className="mt-1 truncate text-lg font-medium text-white/85">
              {playerState.item.artists.map((artist) => artist.name).join(", ")}
            </p>
          </div>

          <div className="mt-auto w-full space-y-4">
            <div className="w-full">
              <input
                aria-label="Track progress"
                type="range"
                min={0}
                max={duration || 1}
                value={displayedProgress}
                onChange={(event) => {
                  setSeeking(true);
                  setProgress(Number(event.currentTarget.value));
                }}
                onPointerUp={(event) => void seek(Number(event.currentTarget.value))}
                onKeyUp={(event) => {
                  if (event.key.startsWith("Arrow")) void seek(Number(event.currentTarget.value));
                }}
                className="h-1 w-full cursor-pointer accent-green-400"
              />
              <div className="flex justify-between text-sm font-medium text-white/85">
                <span>{formatTime(displayedProgress)}</span>
                <span>{formatTime(duration)}</span>
              </div>
            </div>

            <div className="flex items-center justify-center gap-5">
              <button
                type="button"
                aria-label="Toggle shuffle"
                aria-pressed={playerState.shuffle_state}
                title="Toggle shuffle"
                onClick={() => {
                  const shuffleState = !playerState.shuffle_state;
                  void control("shuffle", "PUT", `?state=${shuffleState}`, (state) => ({
                    ...state,
                    shuffle_state: shuffleState,
                  }));
                }}
                className={`transparent flex h-10 w-10 items-center justify-center rounded-full text-xl transition hover:text-green-300 disabled:opacity-50 ${
                  playerState.shuffle_state ? "text-green-400" : "text-white/70"
                }`}
              >
                ⤨
              </button>
              <button
                type="button"
                aria-label="Previous track"
                title={progress > 3000 ? "Restart track" : "Previous track"}
                onClick={() => void rewind()}
                className="transparent flex h-10 w-10 items-center justify-center rounded-full text-2xl transition hover:scale-110 disabled:opacity-50"
              >
                ⏮
              </button>
              <button
                type="button"
                aria-label={playerState.is_playing ? "Pause" : "Play"}
                title={playerState.is_playing ? "Pause" : "Play"}
                onClick={() => {
                  const isPlaying = !playerState.is_playing;
                  void control(isPlaying ? "play" : "pause", "PUT", "", (state) => ({
                    ...state,
                    is_playing: isPlaying,
                  }));
                }}
                className="transparent flex h-14 w-14 items-center justify-center rounded-full text-2xl shadow-lg transition duration-200 hover:scale-105 hover:bg-white/20 focus-visible:outline focus-visible:outline-2 focus-visible:outline-green-400"
              >
                {playerState.is_playing ? (
                  <span
                    aria-hidden="true"
                    className="flex items-center gap-1"
                  >
                    <span className="h-5 w-1.5 rounded-sm bg-current" />
                    <span className="h-5 w-1.5 rounded-sm bg-current" />
                  </span>
                ) : (
                  <span
                    aria-hidden="true"
                    className="translate-x-0.5"
                  >
                    ▶
                  </span>
                )}
              </button>
              <button
                type="button"
                aria-label="Next track"
                title="Next track"
                onClick={() => void control("next", "POST")}
                className="transparent flex h-10 w-10 items-center justify-center rounded-full text-2xl transition hover:scale-110 disabled:opacity-50"
              >
                ⏭
              </button>
              <button
                type="button"
                aria-label={`Repeat ${playerState.repeat_state}`}
                aria-pressed={playerState.repeat_state !== "off"}
                title={`Repeat: ${playerState.repeat_state}`}
                onClick={() => {
                  const next =
                    playerState.repeat_state === "off"
                      ? "context"
                      : playerState.repeat_state === "context"
                        ? "track"
                        : "off";
                  void control("repeat", "PUT", `?state=${next}`, (state) => ({
                    ...state,
                    repeat_state: next,
                  }));
                }}
                className={`transparent flex h-10 w-10 items-center justify-center rounded-full text-xl transition hover:text-green-300 disabled:opacity-50 ${
                  playerState.repeat_state !== "off" ? "text-green-400" : "text-white/70"
                }`}
              >
                ↻{playerState.repeat_state === "track" ? "₁" : ""}
              </button>
            </div>
          </div>
        </>
      ) : (
        <div className="flex flex-1 flex-col items-center justify-center gap-5 text-center">
          <div
            aria-hidden="true"
            className="transparent flex h-20 w-20 items-center justify-center rounded-full text-4xl text-green-400"
          >
            ♫
          </div>
          <div>
            <p className="text-xl font-semibold">Nothing playing right now</p>
            <p className="mx-auto mt-2 max-w-56 text-base font-medium leading-6 text-white/85">
              Start playing something on Spotify and it will show up here.
            </p>
          </div>
        </div>
      )}
      {error && (
        <p
          role="alert"
          className="text-center text-sm font-medium text-red-200"
        >
          {error}
        </p>
      )}
    </div>
  );
}
