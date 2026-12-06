import { useCallback, useEffect, useRef, useState } from "react";

import { connectSpotify, refreshSpotifySession, restoreSpotifySession, type SpotifyTokens } from "../utils/spotify";

export default function useSpotifySession() {
  const [tokens, setTokens] = useState<SpotifyTokens | null>(null);
  const refreshInFlight = useRef<Promise<SpotifyTokens> | null>(null);
  const reauthorizationInFlight = useRef<Promise<SpotifyTokens> | null>(null);
  const tokensRef = useRef(tokens);
  tokensRef.current = tokens;

  const refreshSession = useCallback(async (refreshToken: string) => {
    let request = refreshInFlight.current;
    if (!request) {
      request = refreshSpotifySession(refreshToken);
      refreshInFlight.current = request;
    }

    try {
      const refreshedTokens = await request;
      setTokens(refreshedTokens);
      return refreshedTokens;
    } finally {
      if (refreshInFlight.current === request) refreshInFlight.current = null;
    }
  }, []);

  const refreshTokens = useCallback(async () => {
    const refreshToken = tokensRef.current?.refresh_token;
    if (!refreshToken) throw new Error("Spotify session is not available");
    return refreshSession(refreshToken);
  }, [refreshSession]);

  const reauthorize = useCallback(async () => {
    let request = reauthorizationInFlight.current;
    if (!request) {
      request = connectSpotify();
      reauthorizationInFlight.current = request;
    }

    try {
      const connectedTokens = await request;
      setTokens(connectedTokens);
      return connectedTokens;
    } finally {
      if (reauthorizationInFlight.current === request) reauthorizationInFlight.current = null;
    }
  }, []);

  useEffect(() => {
    let cancelled = false;

    const initializeSpotify = async () => {
      try {
        const restoredTokens = await restoreSpotifySession();
        if (cancelled) return;
        if (restoredTokens) {
          setTokens(restoredTokens);
          return;
        }

        const connectedTokens = await connectSpotify();
        if (!cancelled) setTokens(connectedTokens);
      } catch (error) {
        if (!cancelled) console.error("Could not initialize Spotify", error);
      }
    };

    void initializeSpotify();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!tokens) return;

    let timeout: ReturnType<typeof setTimeout>;
    let cancelled = false;
    const refresh = async () => {
      try {
        const refreshedTokens = await refreshSession(tokens.refresh_token);
        if (!cancelled) setTokens(refreshedTokens);
      } catch (error) {
        if (!cancelled) {
          console.error("Could not refresh Spotify access token", error);
          timeout = setTimeout(refresh, 30_000);
        }
      }
    };

    const refreshBeforeExpiryMs = Math.max((tokens.expires_in - 60) * 1000, 1000);
    timeout = setTimeout(refresh, refreshBeforeExpiryMs);

    return () => {
      cancelled = true;
      clearTimeout(timeout);
    };
  }, [tokens, refreshSession]);

  return { tokens, refreshTokens, reauthorize };
}
