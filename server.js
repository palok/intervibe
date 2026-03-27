const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { URL } = require("url");

const envPath = path.join(__dirname, ".env");
if (fs.existsSync(envPath)) {
  const envLines = fs.readFileSync(envPath, "utf8").split(/\r?\n/);
  for (const line of envLines) {
    if (!line || line.trim().startsWith("#")) {
      continue;
    }
    const separatorIndex = line.indexOf("=");
    if (separatorIndex === -1) {
      continue;
    }
    const key = line.slice(0, separatorIndex).trim();
    const value = line.slice(separatorIndex + 1).trim();
    if (!(key in process.env)) {
      process.env[key] = value;
    }
  }
}

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || "127.0.0.1";
const SPOTIFY_CLIENT_ID = process.env.SPOTIFY_CLIENT_ID || "";
const SPOTIFY_CLIENT_SECRET = process.env.SPOTIFY_CLIENT_SECRET || "";
const SPOTIFY_REDIRECT_URI = process.env.SPOTIFY_REDIRECT_URI || `http://${HOST}:${PORT}/api/spotify/callback`;
const PUBLIC_DIR = path.join(__dirname, "public");
const SESSION_COOKIE = "intervibe_sid";
const SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 7;
const sessions = new Map();

let spotifyTokenCache = {
  accessToken: "",
  expiresAt: 0,
};

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".ico": "image/x-icon",
};

function sendJson(response, statusCode, payload, headers = {}) {
  const body = JSON.stringify(payload);
  response.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    ...headers,
  });
  response.end(body);
}

function sendText(response, statusCode, body, headers = {}) {
  response.writeHead(statusCode, {
    "Content-Type": "text/plain; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    ...headers,
  });
  response.end(body);
}

function redirect(response, location, headers = {}) {
  response.writeHead(302, {
    Location: location,
    ...headers,
  });
  response.end();
}

function serveStaticFile(response, requestPath) {
  const safePath = path.normalize(requestPath).replace(/^(\.\.[/\\])+/, "");
  let filePath = path.join(PUBLIC_DIR, safePath === "/" ? "index.html" : safePath);
  if (!filePath.startsWith(PUBLIC_DIR)) {
    sendText(response, 403, "Forbidden");
    return;
  }

  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    filePath = path.join(PUBLIC_DIR, "index.html");
  }

  fs.readFile(filePath, (error, content) => {
    if (error) {
      sendText(response, 500, "Unable to read file");
      return;
    }

    const extension = path.extname(filePath).toLowerCase();
    response.writeHead(200, {
      "Content-Type": MIME_TYPES[extension] || "application/octet-stream",
      "Content-Length": content.length,
    });
    response.end(content);
  });
}

function parseCookies(header = "") {
  return header.split(";").reduce((cookies, pair) => {
    const separatorIndex = pair.indexOf("=");
    if (separatorIndex === -1) {
      return cookies;
    }
    const key = pair.slice(0, separatorIndex).trim();
    const value = pair.slice(separatorIndex + 1).trim();
    cookies[key] = decodeURIComponent(value);
    return cookies;
  }, {});
}

function makeCookie(value, expiresAt = Date.now() + SESSION_TTL_MS) {
  return `${SESSION_COOKIE}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax; Expires=${new Date(expiresAt).toUTCString()}`;
}

function clearCookie() {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Expires=${new Date(0).toUTCString()}`;
}

function getSession(request) {
  const cookies = parseCookies(request.headers.cookie || "");
  const sessionId = cookies[SESSION_COOKIE];
  if (!sessionId) {
    return null;
  }

  const session = sessions.get(sessionId);
  if (!session) {
    return null;
  }

  session.expiresAt = Date.now() + SESSION_TTL_MS;
  return { sessionId, session };
}

function getOrCreateSession(request) {
  const existing = getSession(request);
  if (existing) {
    return { ...existing, setCookie: null };
  }

  const sessionId = crypto.randomUUID();
  const session = {
    oauthState: "",
    tokens: null,
    profile: null,
    expiresAt: Date.now() + SESSION_TTL_MS,
  };
  sessions.set(sessionId, session);
  return {
    sessionId,
    session,
    setCookie: makeCookie(sessionId, session.expiresAt),
  };
}

function pruneSessions() {
  const now = Date.now();
  for (const [sessionId, session] of sessions.entries()) {
    if (session.expiresAt < now) {
      sessions.delete(sessionId);
    }
  }
}

async function readJsonBody(request) {
  const chunks = [];
  for await (const chunk of request) {
    chunks.push(chunk);
  }
  if (chunks.length === 0) {
    return {};
  }
  const body = Buffer.concat(chunks).toString("utf8");
  return body ? JSON.parse(body) : {};
}

function assertSpotifyConfigured() {
  if (!SPOTIFY_CLIENT_ID || !SPOTIFY_CLIENT_SECRET) {
    throw new Error("Spotify credentials are missing. Populate .env first.");
  }
}

function spotifyBasicAuth() {
  return Buffer.from(`${SPOTIFY_CLIENT_ID}:${SPOTIFY_CLIENT_SECRET}`).toString("base64");
}

async function fetchSpotifyToken(body) {
  const response = await fetch("https://accounts.spotify.com/api/token", {
    method: "POST",
    headers: {
      Authorization: `Basic ${spotifyBasicAuth()}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body,
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`Spotify token request failed: ${response.status} ${errorText}`);
  }

  return response.json();
}

async function getSpotifyAccessToken() {
  const now = Date.now();
  if (spotifyTokenCache.accessToken && spotifyTokenCache.expiresAt > now + 30_000) {
    return spotifyTokenCache.accessToken;
  }

  assertSpotifyConfigured();
  const payload = await fetchSpotifyToken("grant_type=client_credentials");
  spotifyTokenCache = {
    accessToken: payload.access_token,
    expiresAt: now + payload.expires_in * 1000,
  };
  return spotifyTokenCache.accessToken;
}

async function refreshUserToken(session) {
  if (!session.tokens?.refreshToken) {
    throw new Error("Spotify session is missing a refresh token.");
  }

  const payload = await fetchSpotifyToken(`grant_type=refresh_token&refresh_token=${encodeURIComponent(session.tokens.refreshToken)}`);
  session.tokens = {
    accessToken: payload.access_token,
    refreshToken: payload.refresh_token || session.tokens.refreshToken,
    expiresAt: Date.now() + payload.expires_in * 1000,
    scope: payload.scope || session.tokens.scope,
  };
  return session.tokens.accessToken;
}

async function getUserAccessToken(session) {
  if (!session?.tokens?.accessToken) {
    throw new Error("Spotify user authentication is required.");
  }

  if (session.tokens.expiresAt > Date.now() + 30_000) {
    return session.tokens.accessToken;
  }

  return refreshUserToken(session);
}

async function spotifyApiRequest(session, endpoint, options = {}) {
  const token = await getUserAccessToken(session);
  const response = await fetch(`https://api.spotify.com/v1${endpoint}`, {
    ...options,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(options.headers || {}),
    },
  });

  if (response.status === 204) {
    return null;
  }

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`Spotify API failed: ${response.status} ${errorText}`);
  }

  const contentType = response.headers.get("content-type") || "";
  if (!contentType.includes("application/json")) {
    return null;
  }
  return response.json();
}

async function spotifyApiRequestAbsolute(session, url, options = {}) {
  const token = await getUserAccessToken(session);
  const response = await fetch(url, {
    ...options,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(options.headers || {}),
    },
  });

  if (response.status === 204) {
    return null;
  }

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`Spotify API failed: ${response.status} ${errorText}`);
  }

  const contentType = response.headers.get("content-type") || "";
  if (!contentType.includes("application/json")) {
    return null;
  }
  return response.json();
}

function requireSession(request, response) {
  const payload = getSession(request);
  if (!payload?.session) {
    sendJson(response, 401, { error: "Spotify login required." });
    return null;
  }
  return payload;
}

function getGrantedScopes(session) {
  return new Set(String(session?.tokens?.scope || "").split(/\s+/).filter(Boolean));
}

function sessionHasScopes(session, requiredScopes) {
  const grantedScopes = getGrantedScopes(session);
  return requiredScopes.every((scope) => grantedScopes.has(scope));
}

function buildRecommendationProfile(intensity, kind) {
  const profiles = {
    1: { genres: ["ambient", "acoustic", "chill"], keywords: ["cool down", "recovery", "calm", "breathe"], vibe: "Low intensity" },
    2: { genres: ["indie-pop", "dance", "electro"], keywords: ["easy run", "warm up", "steady", "light cardio"], vibe: "Easy effort" },
    3: { genres: ["dance", "house", "pop"], keywords: ["tempo run", "steady pace", "cardio", "training"], vibe: "Steady effort" },
    4: { genres: ["edm", "house", "techno"], keywords: ["interval training", "power run", "sprint", "workout"], vibe: "High intensity" },
    5: { genres: ["work-out", "techno", "edm"], keywords: ["HIIT", "max effort", "sprint", "beast mode"], vibe: "Peak intensity" },
  };

  const base = profiles[intensity] || profiles[3];
  if (kind === "warmup") {
    return {
      ...base,
      genres: ["chill", "indie-pop", "acoustic"],
      keywords: ["warm up", "easy cardio", "light run", "steady"],
      vibe: "Warm-up",
    };
  }
  if (kind === "cooldown") {
    return {
      ...base,
      genres: ["ambient", "chill", "acoustic"],
      keywords: ["cool down", "recovery", "slow ride", "breathe"],
      vibe: "Cool-down",
    };
  }
  return base;
}

function trackPreviewLabel(track) {
  return track.preview_url ? "Preview available" : "No preview clip";
}

function mapSpotifyTrack(track, energy = "Manual selection") {
  return {
    id: track.id,
    uri: track.uri,
    name: track.name,
    artist: track.artists?.map((artist) => artist.name).join(", ") || "Unknown artist",
    albumArt: track.album?.images?.[0]?.url || "",
    previewUrl: track.preview_url || "",
    externalUrl: track.external_urls?.spotify || "",
    energy,
    danceability: trackPreviewLabel(track),
  };
}

async function searchSpotifyTracks(token, term) {
  const limitCandidates = ["10", null];
  let lastError = null;

  for (const limit of limitCandidates) {
    const searchUrl = new URL("https://api.spotify.com/v1/search");
    searchUrl.searchParams.set("q", term);
    searchUrl.searchParams.set("type", "track");
    searchUrl.searchParams.set("market", "US");
    if (limit !== null) {
      searchUrl.searchParams.set("limit", limit);
    }

    const response = await fetch(searchUrl, {
      headers: {
        Authorization: `Bearer ${token}`,
      },
    });

    if (response.ok) {
      return response.json();
    }

    const errorText = await response.text();
    lastError = new Error(`Spotify track search failed: ${response.status} ${errorText}`);
    console.error(`[spotify-search] term="${term}" limit=${limit ?? "default"} ${errorText}`);

    if (!errorText.includes("Invalid limit")) {
      throw lastError;
    }
  }

  throw lastError || new Error("Spotify track search failed");
}

async function searchSpotifyCatalog(token, term) {
  const searchUrl = new URL("https://api.spotify.com/v1/search");
  searchUrl.searchParams.set("q", term);
  searchUrl.searchParams.set("type", "track,artist");
  searchUrl.searchParams.set("market", "US");

  const response = await fetch(searchUrl, {
    headers: {
      Authorization: `Bearer ${token}`,
    },
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`Spotify catalog search failed: ${response.status} ${errorText}`);
  }

  const payload = await response.json();
  return {
    tracks: (payload.tracks?.items || [])
      .filter((track) => track && track.type === "track" && track.uri)
      .slice(0, 8)
      .map((track) => mapSpotifyTrack(track)),
    artists: (payload.artists?.items || [])
      .filter((artist) => artist && artist.id)
      .slice(0, 8)
      .map((artist) => ({
        id: artist.id,
        name: artist.name,
        imageUrl: artist.images?.[0]?.url || "",
        followers: artist.followers?.total || 0,
      })),
  };
}

async function fetchArtistTopTracks(token, artistId) {
  const response = await fetch(`https://api.spotify.com/v1/artists/${encodeURIComponent(artistId)}/top-tracks?market=US`, {
    headers: {
      Authorization: `Bearer ${token}`,
    },
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`Spotify artist tracks failed: ${response.status} ${errorText}`);
  }

  const payload = await response.json();
  return (payload.tracks || [])
    .filter((track) => track && track.type === "track" && track.uri)
    .slice(0, 10)
    .map((track) => mapSpotifyTrack(track, "Artist catalog"));
}

async function fetchRecommendations(query) {
  const intensity = Math.max(1, Math.min(5, Number(query.intensity || 3)));
  const kind = String(query.kind || "main");
  const excludeId = String(query.excludeId || "");
  const profile = buildRecommendationProfile(intensity, kind);
  const token = await getSpotifyAccessToken();

  const searchTerms = [
    `${profile.genres[0]} ${profile.keywords[0]}`,
    `${profile.genres[1]} ${profile.keywords[1]}`,
    `${profile.genres[2]} ${profile.keywords[2]}`,
    `${profile.keywords[3]} playlist`,
  ];

  let tracks = [];
  for (const term of searchTerms) {
    const payload = await searchSpotifyTracks(token, term);
    tracks = tracks.concat(payload.tracks?.items || []);
  }

  const uniqueTracks = tracks.filter((track, index, allTracks) => {
    return track && allTracks.findIndex((candidate) => candidate.id === track.id) === index;
  });

  const filteredTracks = uniqueTracks.filter((track) => track.id !== excludeId).slice(0, 12);
  if (filteredTracks.length === 0) {
    throw new Error("No Spotify tracks matched this interval profile.");
  }

  const scored = filteredTracks
    .map((track, index) => {
      const searchable = `${track.name} ${track.album?.name || ""} ${track.artists?.map((artist) => artist.name).join(" ") || ""}`.toLowerCase();
      const keywordHits = profile.keywords.reduce((count, keyword) => {
        return count + (searchable.includes(keyword.toLowerCase()) ? 1 : 0);
      }, 0);
      const genreHits = profile.genres.reduce((count, genre) => {
        return count + (searchable.includes(genre.toLowerCase()) ? 1 : 0);
      }, 0);
      const popularityScore = typeof track.popularity === "number" ? track.popularity / 10 : 0;
      const previewBonus = track.preview_url ? 3 : 0;
      const explicitPenalty = track.explicit ? 2 : 0;
      const positionBonus = Math.max(0, 8 - index);

      return {
        track,
        score: keywordHits * 6 + genreHits * 4 + popularityScore + previewBonus + positionBonus - explicitPenalty,
      };
    })
    .sort((left, right) => left.score - right.score);

  const choice = scored[scored.length - 1];
  return {
    id: choice.track.id,
    uri: choice.track.uri,
    name: choice.track.name,
    artist: choice.track.artists?.map((artist) => artist.name).join(", ") || "Unknown artist",
    albumArt: choice.track.album?.images?.[0]?.url || "",
    previewUrl: choice.track.preview_url || "",
    externalUrl: choice.track.external_urls?.spotify || "",
    energy: profile.vibe,
    danceability: trackPreviewLabel(choice.track),
  };
}

async function handleSpotifyLogin(request, response) {
  assertSpotifyConfigured();
  const { session, setCookie } = getOrCreateSession(request);
  const oauthState = crypto.randomUUID();
  session.oauthState = oauthState;

  const authorizeUrl = new URL("https://accounts.spotify.com/authorize");
  authorizeUrl.searchParams.set("client_id", SPOTIFY_CLIENT_ID);
  authorizeUrl.searchParams.set("response_type", "code");
  authorizeUrl.searchParams.set("redirect_uri", SPOTIFY_REDIRECT_URI);
  authorizeUrl.searchParams.set(
    "scope",
    "streaming user-read-email user-read-private user-read-playback-state user-read-currently-playing user-modify-playback-state playlist-read-private playlist-read-collaborative",
  );
  authorizeUrl.searchParams.set("state", oauthState);
  authorizeUrl.searchParams.set("show_dialog", "true");

  redirect(response, authorizeUrl.toString(), setCookie ? { "Set-Cookie": setCookie } : {});
}

async function handleSpotifyCallback(request, response, url) {
  const sessionPayload = requireSession(request, response);
  if (!sessionPayload) {
    return;
  }

  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  const error = url.searchParams.get("error");
  if (error) {
    redirect(response, `/?spotify_error=${encodeURIComponent(error)}`);
    return;
  }
  if (!code || !state || state !== sessionPayload.session.oauthState) {
    redirect(response, "/?spotify_error=state_mismatch");
    return;
  }

  try {
    assertSpotifyConfigured();
    const payload = await fetchSpotifyToken(
      `grant_type=authorization_code&code=${encodeURIComponent(code)}&redirect_uri=${encodeURIComponent(SPOTIFY_REDIRECT_URI)}`,
    );
    sessionPayload.session.tokens = {
      accessToken: payload.access_token,
      refreshToken: payload.refresh_token,
      expiresAt: Date.now() + payload.expires_in * 1000,
      scope: payload.scope,
    };
    sessionPayload.session.oauthState = "";
    sessionPayload.session.profile = await spotifyApiRequest(sessionPayload.session, "/me");
    redirect(response, "/?spotify=connected", {
      "Set-Cookie": makeCookie(sessionPayload.sessionId, sessionPayload.session.expiresAt),
    });
  } catch (callbackError) {
    console.error("[spotify-callback]", callbackError);
    redirect(response, `/?spotify_error=${encodeURIComponent(callbackError.message)}`);
  }
}

async function handleSpotifyStatus(request, response) {
  const sessionPayload = getSession(request);
  if (!sessionPayload?.session?.tokens) {
    sendJson(response, 200, {
      configured: Boolean(SPOTIFY_CLIENT_ID && SPOTIFY_CLIENT_SECRET),
      authenticated: false,
      redirectUri: SPOTIFY_REDIRECT_URI,
    });
    return;
  }

  try {
    const profile = await spotifyApiRequest(sessionPayload.session, "/me");
    sessionPayload.session.profile = profile;
    sendJson(response, 200, {
      configured: Boolean(SPOTIFY_CLIENT_ID && SPOTIFY_CLIENT_SECRET),
      authenticated: true,
      user: {
        id: profile.id,
        displayName: profile.display_name || profile.id,
        product: profile.product,
        country: profile.country,
      },
      premium: profile.product === "premium",
      scopes: Array.from(getGrantedScopes(sessionPayload.session)),
      redirectUri: SPOTIFY_REDIRECT_URI,
    });
  } catch (statusError) {
    console.error("[spotify-status]", statusError);
    sendJson(response, 401, {
      configured: Boolean(SPOTIFY_CLIENT_ID && SPOTIFY_CLIENT_SECRET),
      authenticated: false,
      error: statusError.message,
      redirectUri: SPOTIFY_REDIRECT_URI,
    });
  }
}

async function handleSdkToken(request, response) {
  const sessionPayload = requireSession(request, response);
  if (!sessionPayload) {
    return;
  }

  try {
    const accessToken = await getUserAccessToken(sessionPayload.session);
    sendJson(response, 200, { accessToken });
  } catch (tokenError) {
    sendJson(response, 401, { error: tokenError.message });
  }
}

async function handleExportSession(request, response) {
  const sessionPayload = requireSession(request, response);
  if (!sessionPayload) {
    return;
  }

  sendJson(response, 200, {
    tokens: sessionPayload.session.tokens,
    profile: sessionPayload.session.profile,
  });
}

async function handleImportSession(request, response) {
  try {
    const body = await readJsonBody(request);
    if (!body?.tokens?.accessToken || !body?.tokens?.refreshToken) {
      sendJson(response, 400, { error: "A stored Spotify session is required." });
      return;
    }

    const sessionId = crypto.randomUUID();
    const session = {
      oauthState: "",
      tokens: {
        accessToken: body.tokens.accessToken,
        refreshToken: body.tokens.refreshToken,
        expiresAt: Number(body.tokens.expiresAt || 0),
        scope: body.tokens.scope || "",
      },
      profile: body.profile || null,
      expiresAt: Date.now() + SESSION_TTL_MS,
    };
    sessions.set(sessionId, session);

    sendJson(
      response,
      200,
      { ok: true },
      { "Set-Cookie": makeCookie(sessionId, session.expiresAt) },
    );
  } catch (importError) {
    sendJson(response, 500, { error: importError.message });
  }
}

async function handleDevices(request, response) {
  const sessionPayload = requireSession(request, response);
  if (!sessionPayload) {
    return;
  }

  try {
    const payload = await spotifyApiRequest(sessionPayload.session, "/me/player/devices");
    sendJson(response, 200, { devices: payload?.devices || [] });
  } catch (devicesError) {
    sendJson(response, 500, { error: devicesError.message });
  }
}

async function handlePlaylists(request, response) {
  const sessionPayload = requireSession(request, response);
  if (!sessionPayload) {
    return;
  }

  if (!sessionHasScopes(sessionPayload.session, ["playlist-read-private", "playlist-read-collaborative"])) {
    sendJson(response, 403, {
      error: "Spotify playlist access requires a fresh login with playlist permissions. Log out and log back in.",
    });
    return;
  }

  try {
    const items = [];
    let nextUrl = "https://api.spotify.com/v1/me/playlists?limit=50";

    while (nextUrl && items.length < 100) {
      const payload = await spotifyApiRequestAbsolute(sessionPayload.session, nextUrl);
      items.push(...(payload?.items || []));
      nextUrl = payload?.next || null;
    }

    sendJson(response, 200, {
      playlists: items
        .map((playlist) => ({
          id: playlist.id,
          name: playlist.name,
          imageUrl: playlist.images?.[0]?.url || "",
          trackCount: playlist.tracks?.total || 0,
          owner: playlist.owner?.display_name || playlist.owner?.id || "",
          ownerId: playlist.owner?.id || "",
          collaborative: Boolean(playlist.collaborative),
        }))
        .filter((playlist) => playlist.ownerId === sessionPayload.session.profile?.id || playlist.collaborative),
    });
  } catch (playlistsError) {
    sendJson(response, 500, { error: playlistsError.message });
  }
}

async function handlePlaylistTracks(request, response, url) {
  const sessionPayload = requireSession(request, response);
  if (!sessionPayload) {
    return;
  }

  if (!sessionHasScopes(sessionPayload.session, ["playlist-read-private", "playlist-read-collaborative"])) {
    sendJson(response, 403, {
      error: "Spotify playlist access requires a fresh login with playlist permissions. Log out and log back in.",
    });
    return;
  }

  const playlistId = url.searchParams.get("playlistId");
  if (!playlistId) {
    sendJson(response, 400, { error: "playlistId is required." });
    return;
  }

  try {
    const items = [];
    let nextUrl = `https://api.spotify.com/v1/playlists/${encodeURIComponent(playlistId)}/items?limit=100`;

    while (nextUrl && items.length < 200) {
      const payload = await spotifyApiRequestAbsolute(sessionPayload.session, nextUrl);
      items.push(...(payload?.items || []));
      nextUrl = payload?.next || null;
    }

    const tracks = items
      .map((item) => item?.item || item?.track)
      .filter((track) => track && track.type === "track" && track.uri)
      .map((track) => mapSpotifyTrack(track, "Playlist selection"));

    sendJson(response, 200, { tracks });
  } catch (playlistTracksError) {
    sendJson(response, 500, { error: playlistTracksError.message });
  }
}

async function handleCatalogSearch(response, url) {
  const query = String(url.searchParams.get("q") || "").trim();
  if (!query) {
    sendJson(response, 400, { error: "Search query is required." });
    return;
  }

  try {
    const token = await getSpotifyAccessToken();
    const results = await searchSpotifyCatalog(token, query);
    sendJson(response, 200, results);
  } catch (searchError) {
    sendJson(response, 500, { error: searchError.message });
  }
}

async function handleArtistTracks(response, url) {
  const artistId = String(url.searchParams.get("artistId") || "").trim();
  if (!artistId) {
    sendJson(response, 400, { error: "artistId is required." });
    return;
  }

  try {
    const token = await getSpotifyAccessToken();
    const tracks = await fetchArtistTopTracks(token, artistId);
    sendJson(response, 200, { tracks });
  } catch (artistTracksError) {
    sendJson(response, 500, { error: artistTracksError.message });
  }
}

async function handleTransferPlayback(request, response) {
  const sessionPayload = requireSession(request, response);
  if (!sessionPayload) {
    return;
  }

  try {
    const body = await readJsonBody(request);
    await spotifyApiRequest(sessionPayload.session, "/me/player", {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        device_ids: [body.deviceId],
        play: Boolean(body.play),
      }),
    });
    sendJson(response, 200, { ok: true });
  } catch (transferError) {
    sendJson(response, 500, { error: transferError.message });
  }
}

async function handlePlay(request, response) {
  const sessionPayload = requireSession(request, response);
  if (!sessionPayload) {
    return;
  }

  try {
    const body = await readJsonBody(request);
    const playUrl = new URL("https://api.spotify.com/v1/me/player/play");
    if (body.deviceId) {
      playUrl.searchParams.set("device_id", body.deviceId);
    }
    const token = await getUserAccessToken(sessionPayload.session);
    const playResponse = await fetch(playUrl, {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        uris: body.uris,
        position_ms: body.positionMs || 0,
      }),
    });

    if (!playResponse.ok && playResponse.status !== 204) {
      const errorText = await playResponse.text();
      throw new Error(`Spotify API failed: ${playResponse.status} ${errorText}`);
    }

    sendJson(response, 200, { ok: true });
  } catch (playError) {
    sendJson(response, 500, { error: playError.message });
  }
}

async function handlePause(request, response) {
  const sessionPayload = requireSession(request, response);
  if (!sessionPayload) {
    return;
  }

  try {
    const body = await readJsonBody(request);
    const pauseUrl = new URL("https://api.spotify.com/v1/me/player/pause");
    if (body.deviceId) {
      pauseUrl.searchParams.set("device_id", body.deviceId);
    }
    const token = await getUserAccessToken(sessionPayload.session);
    const pauseResponse = await fetch(pauseUrl, {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${token}`,
      },
    });

    if (!pauseResponse.ok && pauseResponse.status !== 204) {
      const errorText = await pauseResponse.text();
      throw new Error(`Spotify API failed: ${pauseResponse.status} ${errorText}`);
    }

    sendJson(response, 200, { ok: true });
  } catch (pauseError) {
    sendJson(response, 500, { error: pauseError.message });
  }
}

async function handleVolume(request, response) {
  const sessionPayload = requireSession(request, response);
  if (!sessionPayload) {
    return;
  }

  try {
    const body = await readJsonBody(request);
    const volumeUrl = new URL("https://api.spotify.com/v1/me/player/volume");
    volumeUrl.searchParams.set("volume_percent", String(Math.max(0, Math.min(100, Number(body.volumePercent)))));
    if (body.deviceId) {
      volumeUrl.searchParams.set("device_id", body.deviceId);
    }
    const token = await getUserAccessToken(sessionPayload.session);
    const volumeResponse = await fetch(volumeUrl, {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${token}`,
      },
    });

    if (!volumeResponse.ok && volumeResponse.status !== 204) {
      const errorText = await volumeResponse.text();
      throw new Error(`Spotify API failed: ${volumeResponse.status} ${errorText}`);
    }

    sendJson(response, 200, { ok: true });
  } catch (volumeError) {
    sendJson(response, 500, { error: volumeError.message });
  }
}

async function handleRepeat(request, response) {
  const sessionPayload = requireSession(request, response);
  if (!sessionPayload) {
    return;
  }

  try {
    const body = await readJsonBody(request);
    const repeatUrl = new URL("https://api.spotify.com/v1/me/player/repeat");
    repeatUrl.searchParams.set("state", String(body.state || "off"));
    if (body.deviceId) {
      repeatUrl.searchParams.set("device_id", body.deviceId);
    }
    const token = await getUserAccessToken(sessionPayload.session);
    const repeatResponse = await fetch(repeatUrl, {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${token}`,
      },
    });

    if (!repeatResponse.ok && repeatResponse.status !== 204) {
      const errorText = await repeatResponse.text();
      throw new Error(`Spotify API failed: ${repeatResponse.status} ${errorText}`);
    }

    sendJson(response, 200, { ok: true });
  } catch (repeatError) {
    sendJson(response, 500, { error: repeatError.message });
  }
}

async function handleLogout(request, response) {
  const payload = getSession(request);
  if (payload?.sessionId) {
    sessions.delete(payload.sessionId);
  }
  sendJson(response, 200, { ok: true }, { "Set-Cookie": clearCookie() });
}

const server = http.createServer(async (request, response) => {
  pruneSessions();

  if (!request.url) {
    sendText(response, 400, "Missing request URL");
    return;
  }

  const url = new URL(request.url, `http://${request.headers.host || "localhost"}`);

  try {
    if (request.method === "GET" && url.pathname === "/api/health") {
      sendJson(response, 200, { ok: true });
      return;
    }

    if (request.method === "GET" && url.pathname === "/api/spotify/login") {
      await handleSpotifyLogin(request, response);
      return;
    }

    if (request.method === "GET" && url.pathname === "/api/spotify/callback") {
      await handleSpotifyCallback(request, response, url);
      return;
    }

    if (request.method === "GET" && url.pathname === "/api/spotify/status") {
      await handleSpotifyStatus(request, response);
      return;
    }

    if (request.method === "GET" && url.pathname === "/api/spotify/sdk-token") {
      await handleSdkToken(request, response);
      return;
    }

    if (request.method === "GET" && url.pathname === "/api/spotify/export-session") {
      await handleExportSession(request, response);
      return;
    }

    if (request.method === "POST" && url.pathname === "/api/spotify/import-session") {
      await handleImportSession(request, response);
      return;
    }

    if (request.method === "GET" && url.pathname === "/api/spotify/devices") {
      await handleDevices(request, response);
      return;
    }

    if (request.method === "GET" && url.pathname === "/api/spotify/playlists") {
      await handlePlaylists(request, response);
      return;
    }

    if (request.method === "GET" && url.pathname === "/api/spotify/playlist-tracks") {
      await handlePlaylistTracks(request, response, url);
      return;
    }

    if (request.method === "POST" && url.pathname === "/api/spotify/logout") {
      await handleLogout(request, response);
      return;
    }

    if (request.method === "PUT" && url.pathname === "/api/spotify/device") {
      await handleTransferPlayback(request, response);
      return;
    }

    if (request.method === "PUT" && url.pathname === "/api/spotify/play") {
      await handlePlay(request, response);
      return;
    }

    if (request.method === "PUT" && url.pathname === "/api/spotify/pause") {
      await handlePause(request, response);
      return;
    }

    if (request.method === "PUT" && url.pathname === "/api/spotify/volume") {
      await handleVolume(request, response);
      return;
    }

    if (request.method === "PUT" && url.pathname === "/api/spotify/repeat") {
      await handleRepeat(request, response);
      return;
    }

    if (request.method === "GET" && url.pathname === "/api/spotify/suggest") {
      try {
        const track = await fetchRecommendations(Object.fromEntries(url.searchParams.entries()));
        sendJson(response, 200, { track });
      } catch (suggestError) {
        sendJson(response, 500, { error: suggestError.message });
      }
      return;
    }

    if (request.method === "GET" && url.pathname === "/api/spotify/search") {
      await handleCatalogSearch(response, url);
      return;
    }

    if (request.method === "GET" && url.pathname === "/api/spotify/artist-tracks") {
      await handleArtistTracks(response, url);
      return;
    }

    if (request.method === "GET") {
      serveStaticFile(response, url.pathname);
      return;
    }

    sendText(response, 404, "Not found");
  } catch (serverError) {
    console.error("[server]", serverError);
    sendJson(response, 500, { error: serverError.message });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`Intervibe running at http://${HOST}:${PORT}`);
  console.log(`Spotify redirect URI: ${SPOTIFY_REDIRECT_URI}`);
});
