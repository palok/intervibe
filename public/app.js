const INTENSITY_META = {
  1: { label: "Level 1", color: "#8c8f94", cue: "Recovery. Reset breathing and cadence." },
  2: { label: "Level 2", color: "#8fd3ff", cue: "Easy effort. Set form and rhythm." },
  3: { label: "Level 3", color: "#71c57e", cue: "Steady push. Hold a strong aerobic pace." },
  4: { label: "Level 4", color: "#f0d255", cue: "Threshold work. Stay smooth under pressure." },
  5: { label: "Level 5", color: "#f06c58", cue: "Top effort. Push the interval hard." },
};

const CROSSFADE_SECONDS = 2.5;
const DEFAULT_VOLUME = 0.85;
const STORAGE_KEYS = {
  spotifySession: "intervibe.spotifySession.v1",
  spotifyPrefs: "intervibe.spotifyPrefs.v1",
};

const state = {
  spotifyConfigured: false,
  intervals: [],
  dragHandleIndex: null,
  dragProfileIndex: null,
  lastError: "",
  songSearch: {
    open: false,
    intervalIndex: -1,
    query: "",
    loading: false,
    results: { tracks: [], artists: [] },
    expandedArtistId: "",
    artistTracks: {},
  },
  spotify: {
    authenticated: false,
    premium: false,
    user: null,
    redirectUri: "",
    player: null,
    sdkReady: false,
    sdkDeviceId: "",
    browserPlayerConnected: false,
    browserPlayerActivated: false,
    devices: [],
    selectedDeviceId: "",
    playlists: [],
    selectedPlaylistId: "",
    playbackCardCollapsed: false,
    desiredVolume: DEFAULT_VOLUME,
    initializing: false,
    volumeAnimationToken: 0,
  },
  run: {
    active: false,
    startedAt: 0,
    rafId: 0,
    confettiUntil: 0,
    currentIntervalIndex: -1,
    fadedIntervalId: "",
    fullscreen: false,
    songCardHideTimeout: 0,
    fullscreenExitHideTimeout: 0,
  },
};

const elements = {
  builderView: document.querySelector("#builder-view"),
  runtimeView: document.querySelector("#runtime-view"),
  buildViewButton: document.querySelector("#build-view-button"),
  runViewButton: document.querySelector("#run-view-button"),
  backToEditButton: document.querySelector("#back-to-edit-button"),
  resetRunButton: document.querySelector("#reset-run-button"),
  startRunButton: document.querySelector("#start-run-button"),
  fullscreenButton: document.querySelector("#fullscreen-button"),
  fullscreenExitButton: document.querySelector("#fullscreen-exit-button"),
  totalMinutesInput: document.querySelector("#total-minutes"),
  mainIntervalCountInput: document.querySelector("#main-interval-count"),
  rebuildButton: document.querySelector("#rebuild-button"),
  timelineSummary: document.querySelector("#timeline-summary"),
  intensityProfile: document.querySelector("#intensity-profile"),
  intervalList: document.querySelector("#interval-list"),
  songList: document.querySelector("#song-list"),
  songSearchModal: document.querySelector("#song-search-modal"),
  songSearchBackdrop: document.querySelector("#song-search-backdrop"),
  songSearchClose: document.querySelector("#song-search-close"),
  songSearchTitle: document.querySelector("#song-search-title"),
  songSearchForm: document.querySelector("#song-search-form"),
  songSearchInput: document.querySelector("#song-search-input"),
  songSearchResults: document.querySelector("#song-search-results"),
  spotifyStatus: document.querySelector("#spotify-status"),
  spotifyUserCopy: document.querySelector("#spotify-user-copy"),
  spotifyPlaybackCard: document.querySelector("#spotify-playback-card"),
  spotifyPlaybackBody: document.querySelector("#spotify-playback-body"),
  spotifyPlaybackToggle: document.querySelector("#spotify-playback-toggle"),
  spotifyLoginButton: document.querySelector("#spotify-login-button"),
  spotifyLogoutButton: document.querySelector("#spotify-logout-button"),
  connectBrowserPlayerButton: document.querySelector("#connect-browser-player-button"),
  refreshDevicesButton: document.querySelector("#refresh-devices-button"),
  devicePickerField: document.querySelector("#device-picker-field"),
  deviceActions: document.querySelector("#device-actions"),
  playbackDeviceSelect: document.querySelector("#playback-device-select"),
  playlistPickerField: document.querySelector("#playlist-picker-field"),
  playlistSelect: document.querySelector("#playlist-select"),
  playlistActions: document.querySelector("#playlist-actions"),
  refreshPlaylistsButton: document.querySelector("#refresh-playlists-button"),
  totalDurationPill: document.querySelector("#total-duration-pill"),
  overallRemaining: document.querySelector("#overall-remaining"),
  overallElapsed: document.querySelector("#overall-elapsed"),
  runtimeIntervalName: document.querySelector("#runtime-interval-name"),
  runtimeNextInterval: document.querySelector("#runtime-next-interval"),
  intervalCountdown: document.querySelector("#interval-countdown"),
  runtimeIntervalDuration: document.querySelector("#runtime-interval-duration"),
  runtimeCoachCue: document.querySelector("#runtime-coach-cue"),
  runtimeUpcoming: document.querySelector("#runtime-upcoming"),
  runtimeSongRow: document.querySelector(".runtime-song-row"),
  runtimeSongCard: document.querySelector("#runtime-song-card"),
  runtimeProfile: document.querySelector("#runtime-profile"),
  previousIntervalButton: document.querySelector("#previous-interval-button"),
  nextIntervalButton: document.querySelector("#next-interval-button"),
  ringProgress: document.querySelector("#ring-progress"),
  confettiCanvas: document.querySelector("#confetti-canvas"),
};

const RING_RADIUS = 96;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;
elements.ringProgress.style.strokeDasharray = String(RING_CIRCUMFERENCE);

function createInterval(label, kind, durationSeconds, intensity) {
  return {
    id: crypto.randomUUID(),
    label,
    kind,
    durationSeconds,
    intensity,
    song: null,
    songLoading: false,
  };
}

function createDefaultWorkout(totalMinutes, mainIntervalCount) {
  const totalSeconds = totalMinutes * 60;
  const warmup = Math.max(180, Math.round(totalSeconds * 0.15));
  const cooldown = Math.max(180, Math.round(totalSeconds * 0.12));
  const remaining = Math.max(60 * mainIntervalCount, totalSeconds - warmup - cooldown);
  const mainBase = Math.floor(remaining / mainIntervalCount);
  const intervals = [createInterval("Warm-up", "warmup", warmup, 2)];

  for (let index = 0; index < mainIntervalCount; index += 1) {
    const durationSeconds = index === mainIntervalCount - 1
      ? remaining - mainBase * (mainIntervalCount - 1)
      : mainBase;
    intervals.push(createInterval(`Interval ${index + 1}`, "main", durationSeconds, index % 2 === 0 ? 4 : 3));
  }

  intervals.push(createInterval("Cool-down", "cooldown", cooldown, 1));
  rebalanceIntervals(intervals, totalSeconds);
  return intervals;
}

function sumDuration(intervals) {
  return intervals.reduce((total, interval) => total + interval.durationSeconds, 0);
}

function rebalanceIntervals(intervals, totalSeconds) {
  const minimum = 30;
  let delta = totalSeconds - sumDuration(intervals);
  if (delta === 0) {
    return intervals;
  }

  const adjustableIndexes = intervals.map((_, index) => index).filter((index) => intervals[index].kind === "main");
  if (adjustableIndexes.length === 0) {
    intervals[0].durationSeconds = Math.max(minimum, intervals[0].durationSeconds + delta);
    return intervals;
  }

  let pointer = 0;
  while (delta !== 0) {
    const interval = intervals[adjustableIndexes[pointer % adjustableIndexes.length]];
    if (delta > 0) {
      interval.durationSeconds += 1;
      delta -= 1;
    } else if (interval.durationSeconds > minimum) {
      interval.durationSeconds -= 1;
      delta += 1;
    }
    pointer += 1;
  }

  return intervals;
}

function formatClock(totalSeconds) {
  const safe = Math.max(0, Math.round(totalSeconds));
  const minutes = Math.floor(safe / 60);
  const seconds = safe % 60;
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

function minutesAndSeconds(totalSeconds) {
  return {
    minutes: Math.floor(totalSeconds / 60),
    seconds: totalSeconds % 60,
  };
}

function cumulativeDuration(endIndexExclusive) {
  return state.intervals.slice(0, endIndexExclusive).reduce((total, interval) => total + interval.durationSeconds, 0);
}

function intervalStartSeconds(index) {
  return cumulativeDuration(index);
}

function updateTotalDurationDisplay() {
  const totalSeconds = sumDuration(state.intervals);
  elements.totalDurationPill.textContent = `Total ${formatClock(totalSeconds)}`;
  elements.timelineSummary.textContent = `${state.intervals.length} intervals`;
}

function renderIntensityProfile(activeIndex = -1) {
  const totalSeconds = sumDuration(state.intervals);
  let currentLeft = 0;
  const boundaries = [];
  const barsHtml = state.intervals
    .map((interval, index) => {
      const width = (interval.durationSeconds / totalSeconds) * 100;
      currentLeft += width;
      if (index < state.intervals.length - 1) {
        boundaries.push({ left: currentLeft });
      }
      const barHeight = `${interval.intensity * 20}%`;
      return `
        <button
          class="profile-bar ${index === activeIndex ? "active" : ""}"
          type="button"
          data-profile-index="${index}"
          style="width:${width}%;--bar-height:${barHeight};--bar-color:${INTENSITY_META[interval.intensity].color};"
          aria-label="${interval.label} intensity ${interval.intensity}"
        >
          <span class="profile-bar-label">L${interval.intensity}</span>
        </button>
      `;
    })
    .join("");

  const handlesHtml = boundaries
    .map((item, index) => `
      <button class="profile-handle" type="button" data-handle-index="${index}" aria-label="Adjust profile divider ${index + 1}" style="left:${item.left}%"></button>
    `)
    .join("");

  elements.intensityProfile.innerHTML = `
    <div class="intensity-profile-track">
      ${barsHtml}
      ${handlesHtml}
    </div>
  `;
  elements.intensityProfile.querySelectorAll(".profile-bar").forEach((bar) => {
    bar.addEventListener("pointerdown", startProfileDrag);
  });
  elements.intensityProfile.querySelectorAll(".profile-handle").forEach((handle) => {
    handle.addEventListener("pointerdown", startTimelineDrag);
  });
}

function renderRuntimeProfile(activeIndex = 0, activeProgress = 0) {
  const totalSeconds = sumDuration(state.intervals);
  elements.runtimeProfile.innerHTML = `
    <div class="runtime-profile-track">
      ${state.intervals
        .map((interval, index) => {
          const width = (interval.durationSeconds / totalSeconds) * 100;
          const barHeight = `${interval.intensity * 20}%`;
          let progress = 0;
          if (index < activeIndex) {
            progress = 1;
          } else if (index === activeIndex) {
            progress = activeProgress;
          }
          return `<div class="runtime-profile-bar ${index === activeIndex ? "active" : ""}" style="width:${width}%;--bar-height:${barHeight};--bar-color:${INTENSITY_META[interval.intensity].color};--progress:${Math.max(0, Math.min(1, progress))};"></div>`;
        })
        .join("")}
    </div>
  `;
}

function renderIntervals() {
  elements.intervalList.innerHTML = state.intervals
    .map((interval, index) => {
      const parts = minutesAndSeconds(interval.durationSeconds);
      return `
        <article class="interval-card">
          <div>
            <div class="interval-title-row">
              <span class="chip" style="background:${INTENSITY_META[interval.intensity].color};">${INTENSITY_META[interval.intensity].label}</span>
              <strong>${interval.label}</strong>
            </div>
            <p class="interval-meta">${interval.kind} · ${formatClock(interval.durationSeconds)}</p>
          </div>
          <div class="duration-editor">
            <label class="field">
              <span>Minutes</span>
              <input type="number" min="0" max="180" data-minutes-index="${index}" value="${parts.minutes}" />
            </label>
            <label class="field">
              <span>Seconds</span>
              <input type="number" min="0" max="59" data-seconds-index="${index}" value="${parts.seconds}" />
            </label>
          </div>
          <div>
            <label class="field">
              <span>Intensity</span>
              <select class="intensity-select" data-intensity-index="${index}">
                ${[1, 2, 3, 4, 5].map((level) => `<option value="${level}" ${level === interval.intensity ? "selected" : ""}>${INTENSITY_META[level].label}</option>`).join("")}
              </select>
            </label>
          </div>
        </article>
      `;
    })
    .join("");

  elements.intervalList.querySelectorAll("[data-minutes-index]").forEach((input) => input.addEventListener("change", onDurationInput));
  elements.intervalList.querySelectorAll("[data-seconds-index]").forEach((input) => input.addEventListener("change", onDurationInput));
  elements.intervalList.querySelectorAll("[data-intensity-index]").forEach((select) => select.addEventListener("change", onIntensityInput));
}

function songCardMarkup(interval, index) {
  if (!interval.song) {
    return `
      <article class="song-card empty">
        <strong>${interval.label}</strong>
        <p>${INTENSITY_META[interval.intensity].label} interval. Search Spotify and assign the track you want for this slot.</p>
        <button class="link-button" type="button" data-search-index="${index}">Search for song</button>
      </article>
    `;
  }

  return `
    <article class="song-card">
      <div class="song-card-top">
        <div>
          <div class="song-card-label">${interval.label}</div>
          <p class="interval-meta">${INTENSITY_META[interval.intensity].cue}</p>
        </div>
      </div>
      <div class="song-main">
        <img class="song-art" src="${interval.song.albumArt}" alt="${interval.song.name}" />
        <div>
          <div class="song-title">${interval.song.name}</div>
          <p class="song-artist">${interval.song.artist}</p>
        </div>
      </div>
      <div class="song-actions">
        <button class="secondary" type="button" data-preview-index="${index}">${interval.song.uri ? "Play On Selected Device" : "No Track URI"}</button>
        <a class="ghost" href="${interval.song.externalUrl}" target="_blank" rel="noreferrer">Open in Spotify</a>
      </div>
      <button class="link-button" type="button" data-search-index="${index}">Search for song</button>
    </article>
  `;
}

function renderSongs() {
  elements.songList.innerHTML = state.intervals.map(songCardMarkup).join("");
  elements.songList.querySelectorAll("[data-search-index]").forEach((button) => {
    button.addEventListener("click", () => openSongSearch(Number(button.dataset.searchIndex)));
  });
  elements.songList.querySelectorAll("[data-preview-index]").forEach((button) => {
    button.addEventListener("click", () => auditionInterval(Number(button.dataset.previewIndex)));
  });
}

function setIntervalIntensity(index, intensity) {
  const interval = state.intervals[index];
  if (!interval) {
    return;
  }
  const nextIntensity = Math.max(1, Math.min(5, intensity));
  if (interval.intensity === nextIntensity) {
    return;
  }
  interval.intensity = nextIntensity;
  renderAll();
}

function openSongSearch(index) {
  const interval = state.intervals[index];
  if (!interval || !state.spotifyConfigured) {
    return;
  }
  state.songSearch.open = true;
  state.songSearch.intervalIndex = index;
  state.songSearch.query = "";
  state.songSearch.loading = false;
  state.songSearch.results = { tracks: [], artists: [] };
  state.songSearch.expandedArtistId = "";
  state.songSearch.artistTracks = {};
  renderSongSearchModal();
  window.setTimeout(() => {
    elements.songSearchInput.focus();
  }, 0);
}

function closeSongSearch() {
  state.songSearch.open = false;
  state.songSearch.intervalIndex = -1;
  state.songSearch.loading = false;
  state.songSearch.expandedArtistId = "";
  state.songSearch.artistTracks = {};
  renderSongSearchModal();
}

function assignSongToInterval(track) {
  const interval = state.intervals[state.songSearch.intervalIndex];
  if (!interval) {
    return;
  }
  interval.song = track;
  elements.spotifyStatus.textContent = `Assigned ${track.name}`;
  closeSongSearch();
  renderSongs();
  renderRuntimeSnapshot();
}

async function searchSpotifyCatalog() {
  const query = elements.songSearchInput.value.trim();
  if (!query) {
    state.songSearch.query = "";
    state.songSearch.results = { tracks: [], artists: [] };
    state.songSearch.loading = false;
    renderSongSearchModal();
    return;
  }

  state.songSearch.query = query;
  state.songSearch.loading = true;
  state.songSearch.expandedArtistId = "";
  state.songSearch.artistTracks = {};
  renderSongSearchModal();

  try {
    const payload = await apiJson(`/api/spotify/search?q=${encodeURIComponent(query)}`);
    state.songSearch.results = {
      tracks: payload.tracks || [],
      artists: payload.artists || [],
    };
  } catch (error) {
    reportUiError(error.message, error);
    state.songSearch.results = { tracks: [], artists: [] };
  } finally {
    state.songSearch.loading = false;
    renderSongSearchModal();
  }
}

async function toggleArtistResults(artistId) {
  if (state.songSearch.expandedArtistId === artistId) {
    state.songSearch.expandedArtistId = "";
    renderSongSearchModal();
    return;
  }

  state.songSearch.expandedArtistId = artistId;
  if (!state.songSearch.artistTracks[artistId]) {
    state.songSearch.artistTracks[artistId] = { loading: true, tracks: [] };
    renderSongSearchModal();
    try {
      const payload = await apiJson(`/api/spotify/artist-tracks?artistId=${encodeURIComponent(artistId)}`);
      state.songSearch.artistTracks[artistId] = { loading: false, tracks: payload.tracks || [] };
    } catch (error) {
      reportUiError(error.message, error);
      state.songSearch.artistTracks[artistId] = { loading: false, tracks: [] };
    }
  }
  renderSongSearchModal();
}

function renderSongSearchModal() {
  const interval = state.intervals[state.songSearch.intervalIndex];
  const isOpen = state.songSearch.open && Boolean(interval);
  elements.songSearchModal.classList.toggle("hidden", !isOpen);
  elements.songSearchModal.setAttribute("aria-hidden", String(!isOpen));
  if (!isOpen) {
    return;
  }

  elements.songSearchTitle.textContent = `Search for song: ${interval.label}`;
  if (elements.songSearchInput.value !== state.songSearch.query) {
    elements.songSearchInput.value = state.songSearch.query;
  }

  const { tracks, artists } = state.songSearch.results;
  if (state.songSearch.loading) {
    elements.songSearchResults.innerHTML = `<div class="search-results-empty">Searching Spotify...</div>`;
  } else if (!state.songSearch.query) {
    elements.songSearchResults.innerHTML = `<div class="search-results-empty">Search for a song title or artist name.</div>`;
  } else if (tracks.length === 0 && artists.length === 0) {
    elements.songSearchResults.innerHTML = `<div class="search-results-empty">No Spotify results matched "${state.songSearch.query}".</div>`;
  } else {
    const trackSection = tracks.length > 0 ? `
      <section class="search-section">
        <div class="search-section-title">Tracks</div>
        ${tracks.map((track, index) => `
          <button class="search-result-row" type="button" data-assign-track-index="${index}">
            <img class="search-result-art" src="${track.albumArt}" alt="${track.name}" />
            <div class="search-result-copy">
              <strong>${track.name}</strong>
              <span>${track.artist}</span>
            </div>
          </button>
        `).join("")}
      </section>
    ` : "";

    const artistSection = artists.length > 0 ? `
      <section class="search-section">
        <div class="search-section-title">Artists</div>
        ${artists.map((artist, index) => {
          const artistState = state.songSearch.artistTracks[artist.id];
          const expanded = state.songSearch.expandedArtistId === artist.id;
          return `
            <div class="artist-result">
              <button class="artist-row" type="button" data-artist-index="${index}">
                <div class="artist-row-main">
                  ${artist.imageUrl ? `<img class="artist-result-art" src="${artist.imageUrl}" alt="${artist.name}" />` : `<div class="artist-result-art placeholder"></div>`}
                  <div class="search-result-copy">
                    <strong>${artist.name}</strong>
                    <span>${artist.followers ? `${artist.followers.toLocaleString()} followers` : "Artist"}</span>
                  </div>
                </div>
                <span>${expanded ? "Hide songs" : "Browse songs"}</span>
              </button>
              ${expanded ? `
                <div class="artist-track-list">
                  ${artistState?.loading ? `<div class="artist-track-empty">Loading songs...</div>` : (artistState?.tracks || []).length > 0
                    ? artistState.tracks.map((track, trackIndex) => `
                      <button class="artist-track-row" type="button" data-artist-track-artist-index="${index}" data-artist-track-index="${trackIndex}">
                        <img class="search-result-art small" src="${track.albumArt}" alt="${track.name}" />
                        <div class="search-result-copy">
                          <strong>${track.name}</strong>
                          <span>${track.artist}</span>
                        </div>
                      </button>
                    `).join("")
                    : `<div class="artist-track-empty">No playable top tracks found.</div>`}
                </div>
              ` : ""}
            </div>
          `;
        }).join("")}
      </section>
    ` : "";

    elements.songSearchResults.innerHTML = `${trackSection}${artistSection}`;
  }

  elements.songSearchResults.querySelectorAll("[data-assign-track-index]").forEach((button) => {
    button.addEventListener("click", () => {
      const track = state.songSearch.results.tracks[Number(button.dataset.assignTrackIndex)];
      if (track) {
        assignSongToInterval(track);
      }
    });
  });

  elements.songSearchResults.querySelectorAll("[data-artist-index]").forEach((button) => {
    button.addEventListener("click", () => {
      const artist = state.songSearch.results.artists[Number(button.dataset.artistIndex)];
      if (artist) {
        toggleArtistResults(artist.id).catch((error) => reportUiError(error.message, error));
      }
    });
  });

  elements.songSearchResults.querySelectorAll("[data-artist-track-index]").forEach((button) => {
    button.addEventListener("click", () => {
      const artist = state.songSearch.results.artists[Number(button.dataset.artistTrackArtistIndex)];
      const track = state.songSearch.artistTracks[artist?.id]?.tracks?.[Number(button.dataset.artistTrackIndex)];
      if (track) {
        assignSongToInterval(track);
      }
    });
  });
}

function assignTracksToIntervalsSequentially(tracks) {
  state.intervals.forEach((interval, index) => {
    interval.song = tracks[index] || null;
  });
  renderSongs();
  renderRuntimeSnapshot();
}

function reportUiError(message, error) {
  state.lastError = message;
  elements.spotifyStatus.textContent = message;
  console.error(message, error || "");
}

function loadPrefsFromStorage() {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEYS.spotifyPrefs);
    if (!raw) {
      return;
    }
    const prefs = JSON.parse(raw);
    state.spotify.selectedPlaylistId = prefs.selectedPlaylistId || "";
    state.spotify.selectedDeviceId = prefs.selectedDeviceId || "";
    state.spotify.playbackCardCollapsed = Boolean(prefs.playbackCardCollapsed);
  } catch (error) {
    console.error("Unable to load Intervibe prefs from storage.", error);
  }
}

function savePrefsToStorage() {
  try {
    window.localStorage.setItem(
      STORAGE_KEYS.spotifyPrefs,
      JSON.stringify({
        selectedPlaylistId: state.spotify.selectedPlaylistId,
        selectedDeviceId: state.spotify.selectedDeviceId,
        playbackCardCollapsed: state.spotify.playbackCardCollapsed,
      }),
    );
  } catch (error) {
    console.error("Unable to save Intervibe prefs to storage.", error);
  }
}

function clearStoredSpotifySession() {
  try {
    window.localStorage.removeItem(STORAGE_KEYS.spotifySession);
  } catch (error) {
    console.error("Unable to clear stored Spotify session.", error);
  }
}

async function persistSpotifySessionToBrowser() {
  try {
    const payload = await apiJson("/api/spotify/export-session");
    window.localStorage.setItem(STORAGE_KEYS.spotifySession, JSON.stringify(payload));
  } catch (error) {
    console.error("Unable to persist Spotify session locally.", error);
  }
}

async function restoreSpotifySessionFromBrowser() {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEYS.spotifySession);
    if (!raw) {
      return false;
    }
    const payload = JSON.parse(raw);
    await apiJson("/api/spotify/import-session", {
      method: "POST",
      body: JSON.stringify(payload),
    });
    return true;
  } catch (error) {
    console.error("Unable to restore Spotify session from browser storage.", error);
    clearStoredSpotifySession();
    return false;
  }
}

function syncFullscreenUi() {
  document.body.classList.toggle("runtime-fullscreen", state.run.fullscreen);
  elements.fullscreenButton.textContent = state.run.fullscreen ? "Exit Fullscreen" : "Fullscreen";
  elements.runtimeSongRow.classList.toggle("visible", !state.run.fullscreen);
  elements.fullscreenExitButton.classList.remove("visible");
  if (!state.run.fullscreen && state.run.fullscreenExitHideTimeout) {
    window.clearTimeout(state.run.fullscreenExitHideTimeout);
    state.run.fullscreenExitHideTimeout = 0;
  }
}

function showFullscreenExitButton() {
  if (!state.run.fullscreen) {
    return;
  }
  elements.fullscreenExitButton.classList.add("visible");
  if (state.run.fullscreenExitHideTimeout) {
    window.clearTimeout(state.run.fullscreenExitHideTimeout);
  }
  state.run.fullscreenExitHideTimeout = window.setTimeout(() => {
    elements.fullscreenExitButton.classList.remove("visible");
    state.run.fullscreenExitHideTimeout = 0;
  }, 2200);
}

async function enterFullscreenMode() {
  state.run.fullscreen = true;
  syncFullscreenUi();
  if (document.fullscreenElement) {
    return;
  }
  try {
    if (document.documentElement.requestFullscreen) {
      await document.documentElement.requestFullscreen();
    }
  } catch (error) {
    console.error("Browser fullscreen request failed.", error);
  }
}

async function exitFullscreenMode() {
  state.run.fullscreen = false;
  syncFullscreenUi();
  if (!document.fullscreenElement) {
    return;
  }
  try {
    await document.exitFullscreen();
  } catch (error) {
    console.error("Browser fullscreen exit failed.", error);
  }
}

function clearUrlMarkers() {
  const url = new URL(window.location.href);
  url.searchParams.delete("spotify");
  url.searchParams.delete("spotify_error");
  window.history.replaceState({}, "", url.toString());
}

async function apiJson(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: {
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...(options.headers || {}),
    },
  });

  const payload = response.status === 204 ? {} : await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(payload.error || `Request failed: ${response.status}`);
  }
  return payload;
}

function renderSpotifyControls() {
  const {
    authenticated,
    premium,
    user,
    sdkReady,
    browserPlayerActivated,
    devices,
    selectedDeviceId,
    playlists,
    playbackCardCollapsed,
  } = state.spotify;

  elements.spotifyLoginButton.classList.toggle("hidden", authenticated);
  elements.spotifyLogoutButton.classList.toggle("hidden", !authenticated);
  elements.connectBrowserPlayerButton.classList.toggle("hidden", !authenticated || !premium || !sdkReady);
  elements.devicePickerField.classList.toggle("hidden", !authenticated || !premium || devices.length === 0);
  elements.deviceActions.classList.toggle("hidden", !authenticated || !premium);
  elements.playlistPickerField.classList.toggle("hidden", !authenticated || !premium || playlists.length === 0);
  elements.playlistActions.classList.toggle("hidden", !authenticated || !premium);
  elements.spotifyPlaybackToggle.classList.toggle("hidden", !authenticated || !premium);
  elements.spotifyPlaybackCard.classList.toggle("collapsed", playbackCardCollapsed && authenticated && premium);
  elements.spotifyPlaybackToggle.setAttribute("aria-label", playbackCardCollapsed ? "Expand Spotify playback" : "Collapse Spotify playback");

  if (!authenticated) {
    elements.spotifyUserCopy.textContent = "Sign in with Premium to play workouts in the browser or on another Spotify device.";
    return;
  }

  const deviceName = devices.find((device) => device.id === selectedDeviceId)?.name || (sdkReady ? "Intervibe Browser Player" : "No device selected");
  const browserCopy = browserPlayerActivated ? "browser player armed" : "browser player idle";
  elements.spotifyUserCopy.textContent = premium
    ? `${user?.displayName || "Spotify user"} · Premium · ${deviceName} · ${browserCopy}`
    : `${user?.displayName || "Spotify user"} is signed in, but Premium is required for playback.`;
}

function renderDeviceOptions() {
  const devices = state.spotify.devices;
  elements.playbackDeviceSelect.innerHTML = devices
    .map((device) => `<option value="${device.id}" ${device.id === state.spotify.selectedDeviceId ? "selected" : ""}>${device.name}${device.is_active ? " (active)" : ""}</option>`)
    .join("");
}

function renderPlaylistOptions() {
  const playlists = state.spotify.playlists;
  elements.playlistSelect.innerHTML = [
    `<option value="">Select a playlist</option>`,
    ...playlists.map((playlist) => `<option value="${playlist.id}" ${playlist.id === state.spotify.selectedPlaylistId ? "selected" : ""}>${playlist.name} · ${playlist.trackCount} tracks</option>`),
  ].join("");
}

function updateStatusFromQuery() {
  const params = new URLSearchParams(window.location.search);
  const error = params.get("spotify_error");
  const connected = params.get("spotify");
  if (error) {
    reportUiError(`Spotify login failed: ${decodeURIComponent(error)}`, null);
    clearUrlMarkers();
    return;
  }
  if (connected) {
    elements.spotifyStatus.textContent = "Spotify connected";
    clearUrlMarkers();
  }
}

function waitForSpotifySdk() {
  if (window.Spotify) {
    return Promise.resolve(window.Spotify);
  }

  return new Promise((resolve, reject) => {
    const timeout = window.setTimeout(() => reject(new Error("Spotify Web Playback SDK did not load.")), 10000);
    window.onSpotifyWebPlaybackSDKReady = () => {
      window.clearTimeout(timeout);
      resolve(window.Spotify);
    };
  });
}

async function initializeSpotifyPlayer() {
  if (!state.spotify.authenticated || !state.spotify.premium || state.spotify.player || state.spotify.initializing) {
    return;
  }

  state.spotify.initializing = true;
  try {
    await waitForSpotifySdk();
    const player = new window.Spotify.Player({
      name: "Intervibe Browser Player",
      getOAuthToken: async (callback) => {
        try {
          const payload = await apiJson("/api/spotify/sdk-token");
          callback(payload.accessToken);
        } catch (error) {
          reportUiError(error.message, error);
        }
      },
      volume: state.spotify.desiredVolume,
    });

    player.addListener("ready", ({ device_id: deviceId }) => {
      state.spotify.sdkReady = true;
      state.spotify.sdkDeviceId = deviceId;
      if (!state.spotify.selectedDeviceId) {
        state.spotify.selectedDeviceId = deviceId;
      }
      refreshDevices().catch((error) => reportUiError(error.message, error));
      renderSpotifyControls();
    });

    player.addListener("not_ready", ({ device_id: deviceId }) => {
      if (state.spotify.sdkDeviceId === deviceId) {
        state.spotify.sdkReady = false;
      }
      renderSpotifyControls();
    });

    player.addListener("authentication_error", ({ message }) => reportUiError(message, null));
    player.addListener("account_error", ({ message }) => reportUiError(message, null));
    player.addListener("playback_error", ({ message }) => reportUiError(message, null));

    const connected = await player.connect();
    state.spotify.player = player;
    state.spotify.browserPlayerConnected = connected;
    if (!connected) {
      reportUiError("Spotify browser player could not connect.", null);
    }
  } catch (error) {
    reportUiError(error.message, error);
  } finally {
    state.spotify.initializing = false;
    renderSpotifyControls();
  }
}

async function loadSpotifyStatus() {
  return loadSpotifyStatusInternal(false);
}

async function loadSpotifyStatusInternal(hasRetriedRestore) {
  try {
    const payload = await apiJson("/api/spotify/status");
    state.spotifyConfigured = Boolean(payload.configured);
    state.spotify.authenticated = Boolean(payload.authenticated);
    state.spotify.user = payload.user || null;
    state.spotify.premium = Boolean(payload.premium);
    state.spotify.redirectUri = payload.redirectUri || "";

    if (!state.spotifyConfigured) {
      elements.spotifyStatus.textContent = "Add .env credentials";
      renderSpotifyControls();
      return;
    }

    if (!state.spotify.authenticated) {
      if (!hasRetriedRestore) {
        const restored = await restoreSpotifySessionFromBrowser();
        if (restored) {
          return loadSpotifyStatusInternal(true);
        }
      }
      elements.spotifyStatus.textContent = "Spotify login required";
      renderSpotifyControls();
      return;
    }

    if (!state.spotify.premium) {
      elements.spotifyStatus.textContent = "Spotify Premium required";
      renderSpotifyControls();
      return;
    }

    elements.spotifyStatus.textContent = "Spotify Ready";
    await initializeSpotifyPlayer();
    await refreshDevices();
    await refreshPlaylists();
    await persistSpotifySessionToBrowser();
    if (state.spotify.selectedPlaylistId) {
      await applyPlaylistToIntervals(state.spotify.selectedPlaylistId, { silentStatus: true });
    }
  } catch (error) {
    reportUiError(error.message, error);
  }
  renderSpotifyControls();
}

async function refreshDevices() {
  if (!state.spotify.authenticated || !state.spotify.premium) {
    return;
  }

  const payload = await apiJson("/api/spotify/devices");
  let devices = payload.devices || [];
  if (state.spotify.sdkReady && state.spotify.sdkDeviceId && !devices.find((device) => device.id === state.spotify.sdkDeviceId)) {
    devices = [{
      id: state.spotify.sdkDeviceId,
      name: "Intervibe Browser Player",
      type: "Computer",
      is_active: false,
      volume_percent: Math.round(state.spotify.desiredVolume * 100),
    }, ...devices];
  }

  state.spotify.devices = devices;
  if (!devices.find((device) => device.id === state.spotify.selectedDeviceId)) {
    state.spotify.selectedDeviceId = devices[0]?.id || "";
  }
  savePrefsToStorage();
  renderDeviceOptions();
  renderSpotifyControls();
}

async function refreshPlaylists() {
  if (!state.spotify.authenticated || !state.spotify.premium) {
    return;
  }

  const payload = await apiJson("/api/spotify/playlists");
  state.spotify.playlists = payload.playlists || [];
  if (!state.spotify.playlists.find((playlist) => playlist.id === state.spotify.selectedPlaylistId)) {
    state.spotify.selectedPlaylistId = "";
  }
  savePrefsToStorage();
  renderPlaylistOptions();
  renderSpotifyControls();
}

async function applyPlaylistToIntervals(playlistId, options = {}) {
  if (!playlistId) {
    state.spotify.selectedPlaylistId = "";
    savePrefsToStorage();
    return;
  }

  const payload = await apiJson(`/api/spotify/playlist-tracks?playlistId=${encodeURIComponent(playlistId)}`);
  state.spotify.selectedPlaylistId = playlistId;
  savePrefsToStorage();
  assignTracksToIntervalsSequentially(payload.tracks || []);
  renderPlaylistOptions();
  if (!options.silentStatus) {
    elements.spotifyStatus.textContent = "Playlist assigned to intervals";
  }
}

function getSelectedDeviceId() {
  return state.spotify.selectedDeviceId || state.spotify.sdkDeviceId || "";
}

function isBrowserDevice(deviceId = getSelectedDeviceId()) {
  return Boolean(deviceId && state.spotify.sdkDeviceId && deviceId === state.spotify.sdkDeviceId);
}

async function activateBrowserPlayerIfNeeded() {
  if (!state.spotify.player || !isBrowserDevice()) {
    return;
  }
  if (typeof state.spotify.player.activateElement === "function") {
    await state.spotify.player.activateElement();
    state.spotify.browserPlayerActivated = true;
    renderSpotifyControls();
  }
}

async function transferPlaybackToDevice(deviceId, play = false) {
  if (!deviceId) {
    throw new Error("Select a Spotify playback device first.");
  }
  await apiJson("/api/spotify/device", {
    method: "PUT",
    body: JSON.stringify({ deviceId, play }),
  });
}

function sleep(ms) {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

async function setPlaybackVolume(volume) {
  const safeVolume = Math.max(0, Math.min(1, volume));
  state.spotify.desiredVolume = Math.max(state.spotify.desiredVolume, DEFAULT_VOLUME);
  const deviceId = getSelectedDeviceId();
  if (!deviceId) {
    return;
  }

  if (isBrowserDevice(deviceId) && state.spotify.player) {
    await state.spotify.player.setVolume(safeVolume);
    return;
  }

  await apiJson("/api/spotify/volume", {
    method: "PUT",
    body: JSON.stringify({
      deviceId,
      volumePercent: Math.round(safeVolume * 100),
    }),
  });
}

async function setRepeatMode(mode) {
  const deviceId = getSelectedDeviceId();
  if (!deviceId || !state.spotify.authenticated) {
    return;
  }

  await apiJson("/api/spotify/repeat", {
    method: "PUT",
    body: JSON.stringify({
      deviceId,
      state: mode,
    }),
  });
}

async function animatePlaybackVolume(from, to, durationMs) {
  const token = ++state.spotify.volumeAnimationToken;
  const deviceId = getSelectedDeviceId();
  if (!deviceId) {
    return;
  }

  if (durationMs <= 0) {
    await setPlaybackVolume(to);
    return;
  }

  if (isBrowserDevice(deviceId) && state.spotify.player) {
    const startedAt = performance.now();
    await new Promise((resolve) => {
      function frame(now) {
        if (token !== state.spotify.volumeAnimationToken) {
          resolve();
          return;
        }
        const progress = Math.min(1, (now - startedAt) / durationMs);
        const volume = from + (to - from) * progress;
        state.spotify.player.setVolume(Math.max(0, Math.min(1, volume)));
        if (progress < 1) {
          requestAnimationFrame(frame);
        } else {
          resolve();
        }
      }
      requestAnimationFrame(frame);
    });
    return;
  }

  const steps = 4;
  for (let step = 1; step <= steps; step += 1) {
    if (token !== state.spotify.volumeAnimationToken) {
      return;
    }
    const progress = step / steps;
    await apiJson("/api/spotify/volume", {
      method: "PUT",
      body: JSON.stringify({
        deviceId,
        volumePercent: Math.round((from + (to - from) * progress) * 100),
      }),
    });
    await sleep(durationMs / steps);
  }
}

async function playTrackOnSelectedDevice(track, { fadeIn = false, repeatTrack = false } = {}) {
  if (!state.spotify.authenticated || !state.spotify.premium) {
    throw new Error("Spotify Premium login is required for playback.");
  }
  if (!track?.uri) {
    throw new Error("This interval does not have a Spotify track URI.");
  }

  const deviceId = getSelectedDeviceId();
  if (!deviceId) {
    throw new Error("No playback device is selected.");
  }

  if (isBrowserDevice(deviceId)) {
    await activateBrowserPlayerIfNeeded();
  }

  await transferPlaybackToDevice(deviceId, false);
  await sleep(300);
  await setRepeatMode(repeatTrack ? "track" : "off");

  if (fadeIn) {
    await setPlaybackVolume(0.12);
  } else {
    await setPlaybackVolume(DEFAULT_VOLUME);
  }

  await apiJson("/api/spotify/play", {
    method: "PUT",
    body: JSON.stringify({
      deviceId,
      uris: [track.uri],
      positionMs: 0,
    }),
  });

  if (fadeIn) {
    animatePlaybackVolume(0.12, DEFAULT_VOLUME, 1800).catch((error) => reportUiError(error.message, error));
  }
}

async function pauseSelectedDevicePlayback() {
  const deviceId = getSelectedDeviceId();
  if (!deviceId || !state.spotify.authenticated) {
    return;
  }
  try {
    await setRepeatMode("off");
    await apiJson("/api/spotify/pause", {
      method: "PUT",
      body: JSON.stringify({ deviceId }),
    });
  } catch (error) {
    reportUiError(error.message, error);
  }
}

async function auditionInterval(index) {
  try {
    const interval = state.intervals[index];
    if (!interval?.song) {
      throw new Error("No Spotify track is assigned to this interval.");
    }
    await playTrackOnSelectedDevice(interval.song, { fadeIn: false, repeatTrack: false });
    elements.spotifyStatus.textContent = `Playing ${interval.song.name}`;
  } catch (error) {
    reportUiError(error.message, error);
  }
}

function onDurationInput(event) {
  const target = event.currentTarget;
  const index = Number(target.dataset.minutesIndex ?? target.dataset.secondsIndex);
  const interval = state.intervals[index];
  if (!interval) {
    return;
  }

  const card = target.closest(".interval-card");
  const minutesValue = Number(card.querySelector("[data-minutes-index]").value || 0);
  const secondsValue = Number(card.querySelector("[data-seconds-index]").value || 0);
  interval.durationSeconds = Math.max(30, minutesValue * 60 + Math.min(59, Math.max(0, secondsValue)));
  updateTotalDurationDisplay();
  renderIntensityProfile();
  renderIntervals();
  renderRuntimeSnapshot();
}

function onIntensityInput(event) {
  const index = Number(event.currentTarget.dataset.intensityIndex);
  setIntervalIntensity(index, Number(event.currentTarget.value));
}

function startTimelineDrag(event) {
  state.dragHandleIndex = Number(event.currentTarget.dataset.handleIndex);
  window.addEventListener("pointermove", onTimelineDrag);
  window.addEventListener("pointerup", stopTimelineDrag, { once: true });
}

function onTimelineDrag(event) {
  if (state.dragHandleIndex === null) {
    return;
  }

  const rect = elements.intensityProfile.getBoundingClientRect();
  const totalSeconds = sumDuration(state.intervals);
  const relativeX = Math.min(Math.max(event.clientX - rect.left, 0), rect.width);
  const boundarySeconds = Math.round((relativeX / rect.width) * totalSeconds);
  const leftIndex = state.dragHandleIndex;
  const leftBoundaryStart = cumulativeDuration(leftIndex);
  const rightBoundaryEnd = cumulativeDuration(leftIndex + 2);
  const currentBoundary = Math.min(Math.max(boundarySeconds, leftBoundaryStart + 30), rightBoundaryEnd - 30);
  state.intervals[leftIndex].durationSeconds = currentBoundary - leftBoundaryStart;
  state.intervals[leftIndex + 1].durationSeconds = rightBoundaryEnd - currentBoundary;
  updateTotalDurationDisplay();
  renderIntensityProfile();
  renderIntervals();
  renderRuntimeSnapshot();
}

function stopTimelineDrag() {
  state.dragHandleIndex = null;
  window.removeEventListener("pointermove", onTimelineDrag);
}

function levelFromPointer(clientY) {
  const rect = elements.intensityProfile.getBoundingClientRect();
  const relativeY = Math.min(Math.max(clientY - rect.top - 10, 0), rect.height - 10);
  const normalized = 1 - relativeY / (rect.height - 10);
  return Math.max(1, Math.min(5, Math.ceil(normalized * 5)));
}

function startProfileDrag(event) {
  state.dragProfileIndex = Number(event.currentTarget.dataset.profileIndex);
  updateProfileDrag(event);
  window.addEventListener("pointermove", updateProfileDrag);
  window.addEventListener("pointerup", stopProfileDrag, { once: true });
}

function updateProfileDrag(event) {
  if (state.dragProfileIndex === null) {
    return;
  }
  setIntervalIntensity(state.dragProfileIndex, levelFromPointer(event.clientY));
}

function stopProfileDrag() {
  state.dragProfileIndex = null;
  window.removeEventListener("pointermove", updateProfileDrag);
}

function switchView(mode) {
  const isBuilder = mode === "builder";
  elements.builderView.classList.toggle("hidden", !isBuilder);
  elements.runtimeView.classList.toggle("hidden", isBuilder);
  elements.buildViewButton.classList.toggle("active", isBuilder);
  elements.runViewButton.classList.toggle("active", !isBuilder);
  if (isBuilder) {
    exitFullscreenMode().catch(() => {});
  }
  if (!isBuilder) {
    renderRuntimeSnapshot();
  }
}

function currentRunInterval(elapsedSeconds) {
  let cursor = 0;
  for (let index = 0; index < state.intervals.length; index += 1) {
    const nextCursor = cursor + state.intervals[index].durationSeconds;
    if (elapsedSeconds < nextCursor) {
      return {
        index,
        interval: state.intervals[index],
        elapsedInInterval: elapsedSeconds - cursor,
        remainingInInterval: nextCursor - elapsedSeconds,
      };
    }
    cursor = nextCursor;
  }
  return null;
}

function renderRuntimeSong(interval = state.intervals[0]) {
  const song = interval?.song;
  if (!song) {
    elements.runtimeSongCard.innerHTML = `
      <span>No track assigned yet.</span>
      <strong>Use edit mode to search Spotify and assign a track for this interval.</strong>
    `;
    return;
  }

  elements.runtimeSongCard.innerHTML = `
    <div class="runtime-song-main">
      <img class="runtime-song-art" src="${song.albumArt}" alt="${song.name}" />
      <div class="runtime-song-copy">
        <span>Current soundtrack</span>
        <strong>${song.name}</strong>
        <p class="song-artist">${song.artist}</p>
      </div>
    </div>
  `;
}

function renderRuntimeNav(activeIndex = 0) {
  elements.previousIntervalButton.disabled = activeIndex <= 0;
  elements.nextIntervalButton.disabled = activeIndex >= state.intervals.length - 1;
}

function renderRuntimeSnapshot(activeIndex = 0) {
  const totalSeconds = sumDuration(state.intervals);
  const interval = state.intervals[activeIndex] || state.intervals[0];
  const next = state.intervals[activeIndex + 1];
  const meta = INTENSITY_META[interval.intensity];
  if (!state.run.active) {
    state.run.currentIntervalIndex = activeIndex;
  }
  elements.overallRemaining.textContent = formatClock(totalSeconds);
  elements.overallElapsed.textContent = "00:00";
  elements.runtimeIntervalName.textContent = interval.label;
  elements.runtimeNextInterval.textContent = next ? next.label : "Finish";
  elements.runtimeNextInterval.style.color = next ? INTENSITY_META[next.intensity].color : "var(--text)";
  elements.intervalCountdown.textContent = formatClock(interval.durationSeconds);
  elements.runtimeIntervalDuration.textContent = `${formatClock(interval.durationSeconds)} total`;
  elements.runtimeCoachCue.textContent = meta.cue;
  elements.ringProgress.style.stroke = meta.color;
  elements.ringProgress.style.strokeDashoffset = "0";
  renderRuntimeSong(interval);
  renderRuntimeNav(activeIndex);
  renderRuntimeProfile(activeIndex, 0);

  const upcomingCount = state.run.fullscreen ? 1 : 4;
  elements.runtimeUpcoming.innerHTML = state.intervals
    .slice(activeIndex + 1, activeIndex + 1 + upcomingCount)
    .map((item) => `
      <div class="upcoming-item">
        <div>
          <div class="upcoming-item-name" style="color:${INTENSITY_META[item.intensity].color};">${item.label}</div>
          <div class="upcoming-item-meta">${INTENSITY_META[item.intensity].label}</div>
        </div>
        <strong>${formatClock(item.durationSeconds)}</strong>
      </div>
    `)
    .join("");
}

function showRuntimeSongCardCue() {
  elements.runtimeSongRow.classList.add("visible");
  if (!state.run.fullscreen) {
    return;
  }
  if (state.run.songCardHideTimeout) {
    window.clearTimeout(state.run.songCardHideTimeout);
  }
  state.run.songCardHideTimeout = window.setTimeout(() => {
    elements.runtimeSongRow.classList.remove("visible");
    state.run.songCardHideTimeout = 0;
  }, 4000);
}

async function handleIntervalStart(index) {
  const interval = state.intervals[index];
  if (!interval?.song?.uri) {
    reportUiError(`Interval "${interval?.label || "Unknown"}" has no Spotify track assigned.`, null);
    return;
  }

  try {
    await playTrackOnSelectedDevice(interval.song, { fadeIn: index > 0, repeatTrack: true });
    elements.spotifyStatus.textContent = `Playing ${interval.song.name}`;
    showRuntimeSongCardCue();
  } catch (error) {
    reportUiError(error.message, error);
    stopWorkout();
  }
}

async function jumpToInterval(index) {
  const safeIndex = Math.max(0, Math.min(state.intervals.length - 1, index));
  if (!state.intervals[safeIndex]) {
    return;
  }

  if (!state.run.active) {
    renderRuntimeSnapshot(safeIndex);
    return;
  }

  state.run.startedAt = performance.now() - intervalStartSeconds(safeIndex) * 1000;
  state.run.currentIntervalIndex = safeIndex - 1;
  state.run.fadedIntervalId = "";
  tickWorkout();
}

function maybeStartFadeOut(current) {
  if (!state.run.active || state.run.fadedIntervalId === current.interval.id) {
    return;
  }
  const nextInterval = state.intervals[current.index + 1];
  if (!nextInterval?.song?.uri) {
    return;
  }
  if (current.remainingInInterval > CROSSFADE_SECONDS) {
    return;
  }

  state.run.fadedIntervalId = current.interval.id;
  animatePlaybackVolume(DEFAULT_VOLUME, 0.12, Math.max(600, current.remainingInInterval * 1000))
    .catch((error) => reportUiError(error.message, error));
}

async function startWorkout() {
  if (state.run.active) {
    return;
  }

  if (!state.spotify.authenticated || !state.spotify.premium) {
    reportUiError("Log in with Spotify Premium before starting the workout.", null);
    return;
  }
  if (!getSelectedDeviceId()) {
    reportUiError("Select a Spotify playback device before starting the workout.", null);
    return;
  }
  if (!state.intervals.every((interval) => interval.song?.uri)) {
    reportUiError("Assign a Spotify song to every interval before starting the workout.", null);
    return;
  }

  try {
    if (isBrowserDevice()) {
      await activateBrowserPlayerIfNeeded();
    }
    await enterFullscreenMode();
    state.run.active = true;
    state.run.startedAt = performance.now();
    state.run.currentIntervalIndex = -1;
    state.run.fadedIntervalId = "";
    elements.startRunButton.textContent = "Running";
    tickWorkout();
  } catch (error) {
    reportUiError(error.message, error);
  }
}

function stopWorkout() {
  state.run.active = false;
  elements.startRunButton.textContent = "Start Workout";
  if (state.run.rafId) {
    cancelAnimationFrame(state.run.rafId);
  }
  state.run.rafId = 0;
  state.run.currentIntervalIndex = -1;
  state.run.fadedIntervalId = "";
  if (state.run.songCardHideTimeout) {
    window.clearTimeout(state.run.songCardHideTimeout);
    state.run.songCardHideTimeout = 0;
  }
  if (state.run.fullscreenExitHideTimeout) {
    window.clearTimeout(state.run.fullscreenExitHideTimeout);
    state.run.fullscreenExitHideTimeout = 0;
  }
  elements.runtimeSongRow.classList.toggle("visible", !state.run.fullscreen);
  elements.fullscreenExitButton.classList.remove("visible");
  setRepeatMode("off").catch(() => {});
  pauseSelectedDevicePlayback();
  animatePlaybackVolume(0.12, DEFAULT_VOLUME, 1).catch(() => {});
}

function resetWorkoutRun() {
  stopWorkout();
  state.run.confettiUntil = 0;
  elements.confettiCanvas.classList.add("hidden");
  renderRuntimeSnapshot();
}

function tickWorkout() {
  if (!state.run.active) {
    return;
  }

  const elapsedSeconds = (performance.now() - state.run.startedAt) / 1000;
  const totalSeconds = sumDuration(state.intervals);
  if (elapsedSeconds >= totalSeconds) {
    renderCompletionState(totalSeconds);
    return;
  }

  const current = currentRunInterval(elapsedSeconds);
  if (!current) {
    renderCompletionState(totalSeconds);
    return;
  }

  if (current.index !== state.run.currentIntervalIndex) {
    state.run.currentIntervalIndex = current.index;
    state.run.fadedIntervalId = "";
    handleIntervalStart(current.index);
  }

  maybeStartFadeOut(current);

  const intervalProgress = current.elapsedInInterval / current.interval.durationSeconds;
  elements.overallRemaining.textContent = formatClock(totalSeconds - elapsedSeconds);
  elements.overallElapsed.textContent = formatClock(elapsedSeconds);
  elements.runtimeIntervalName.textContent = current.interval.label;
  elements.runtimeNextInterval.textContent = state.intervals[current.index + 1]?.label || "Finish";
  elements.runtimeNextInterval.style.color = state.intervals[current.index + 1]
    ? INTENSITY_META[state.intervals[current.index + 1].intensity].color
    : "var(--text)";
  elements.intervalCountdown.textContent = formatClock(current.remainingInInterval);
  elements.runtimeIntervalDuration.textContent = `${formatClock(current.interval.durationSeconds)} total`;
  elements.runtimeCoachCue.textContent = INTENSITY_META[current.interval.intensity].cue;
  elements.ringProgress.style.stroke = INTENSITY_META[current.interval.intensity].color;
  elements.ringProgress.style.strokeDashoffset = String(RING_CIRCUMFERENCE * intervalProgress);
  renderRuntimeSong(current.interval);
  renderRuntimeNav(current.index);
  renderRuntimeProfile(current.index, intervalProgress);

  const upcomingCount = state.run.fullscreen ? 1 : 4;
  elements.runtimeUpcoming.innerHTML = state.intervals
    .slice(current.index + 1, current.index + 1 + upcomingCount)
    .map((item) => `
      <div class="upcoming-item">
        <div>
          <div class="upcoming-item-name" style="color:${INTENSITY_META[item.intensity].color};">${item.label}</div>
          <div class="upcoming-item-meta">${INTENSITY_META[item.intensity].label}</div>
        </div>
        <strong>${formatClock(item.durationSeconds)}</strong>
      </div>
    `)
    .join("");

  state.run.rafId = requestAnimationFrame(tickWorkout);
}

function renderCompletionState(totalSeconds) {
  stopWorkout();
  elements.overallRemaining.textContent = "00:00";
  elements.overallElapsed.textContent = formatClock(totalSeconds);
  elements.runtimeIntervalName.textContent = "Workout complete";
  elements.runtimeNextInterval.textContent = "Done";
  elements.intervalCountdown.textContent = "00:00";
  elements.runtimeIntervalDuration.textContent = "Finished";
  elements.runtimeCoachCue.textContent = "Class complete. Cool down, recover, and reset for the next session.";
  elements.ringProgress.style.strokeDashoffset = String(RING_CIRCUMFERENCE);
  renderRuntimeNav(state.intervals.length - 1);
  runConfettiForFiveSeconds();
}

function runConfettiForFiveSeconds() {
  const canvas = elements.confettiCanvas;
  const context = canvas.getContext("2d");
  const particles = Array.from({ length: 180 }, () => ({
    x: Math.random(),
    y: Math.random() * -1,
    size: Math.random() * 8 + 4,
    speedY: Math.random() * 0.012 + 0.006,
    speedX: (Math.random() - 0.5) * 0.006,
    color: ["#f06c58", "#f0d255", "#71c57e", "#8fd3ff", "#ff95b8"][Math.floor(Math.random() * 5)],
    rotation: Math.random() * Math.PI,
  }));

  function resizeCanvas() {
    canvas.width = canvas.clientWidth;
    canvas.height = canvas.clientHeight;
  }

  resizeCanvas();
  canvas.classList.remove("hidden");
  state.run.confettiUntil = performance.now() + 5000;

  function frame() {
    context.clearRect(0, 0, canvas.width, canvas.height);
    particles.forEach((particle) => {
      particle.x += particle.speedX;
      particle.y += particle.speedY;
      if (particle.y > 1.1) {
        particle.y = -0.1;
      }
      const x = particle.x * canvas.width;
      const y = particle.y * canvas.height;
      context.save();
      context.translate(x, y);
      context.rotate(particle.rotation + particle.y * 12);
      context.fillStyle = particle.color;
      context.fillRect(-particle.size / 2, -particle.size / 2, particle.size, particle.size * 0.6);
      context.restore();
    });

    if (performance.now() < state.run.confettiUntil) {
      requestAnimationFrame(frame);
    } else {
      canvas.classList.add("hidden");
    }
  }

  requestAnimationFrame(frame);
}

async function rebuildWorkout() {
  const totalMinutes = Math.max(1, Math.min(180, Number(elements.totalMinutesInput.value || 30)));
  const mainIntervals = Math.max(1, Math.min(30, Number(elements.mainIntervalCountInput.value || 4)));
  state.intervals = createDefaultWorkout(totalMinutes, mainIntervals);
  renderAll();
  if (state.spotify.selectedPlaylistId) {
    await applyPlaylistToIntervals(state.spotify.selectedPlaylistId, { silentStatus: true });
  }
}

function renderAll() {
  updateTotalDurationDisplay();
  renderIntensityProfile();
  renderIntervals();
  renderSongs();
  renderRuntimeSnapshot();
  renderSpotifyControls();
  renderPlaylistOptions();
  renderSongSearchModal();
}

elements.rebuildButton.addEventListener("click", () => {
  rebuildWorkout().catch((error) => reportUiError(error.message, error));
});
elements.buildViewButton.addEventListener("click", () => switchView("builder"));
elements.runViewButton.addEventListener("click", () => switchView("runtime"));
elements.backToEditButton.addEventListener("click", () => {
  resetWorkoutRun();
  switchView("builder");
});
elements.fullscreenButton.addEventListener("click", () => {
  const action = state.run.fullscreen ? exitFullscreenMode : enterFullscreenMode;
  action().catch((error) => console.error(error));
});
elements.fullscreenExitButton.addEventListener("click", () => {
  exitFullscreenMode().catch((error) => console.error(error));
});
elements.resetRunButton.addEventListener("click", resetWorkoutRun);
elements.startRunButton.addEventListener("click", startWorkout);
elements.previousIntervalButton.addEventListener("click", () => {
  const baseIndex = Math.max(0, state.run.currentIntervalIndex);
  jumpToInterval(baseIndex - 1).catch((error) => reportUiError(error.message, error));
});
elements.nextIntervalButton.addEventListener("click", () => {
  const baseIndex = Math.max(0, state.run.currentIntervalIndex);
  jumpToInterval(baseIndex + 1).catch((error) => reportUiError(error.message, error));
});
elements.spotifyLoginButton.addEventListener("click", () => {
  window.location.href = "/api/spotify/login";
});
elements.spotifyLogoutButton.addEventListener("click", async () => {
  try {
    await apiJson("/api/spotify/logout", { method: "POST" });
    clearStoredSpotifySession();
    if (state.spotify.player) {
      state.spotify.player.disconnect();
    }
    state.spotify = {
      authenticated: false,
      premium: false,
      user: null,
      redirectUri: "",
      player: null,
      sdkReady: false,
      sdkDeviceId: "",
      browserPlayerConnected: false,
      browserPlayerActivated: false,
      devices: [],
      selectedDeviceId: "",
      playlists: [],
      selectedPlaylistId: "",
      playbackCardCollapsed: false,
      desiredVolume: DEFAULT_VOLUME,
      initializing: false,
      volumeAnimationToken: 0,
    };
    renderAll();
    elements.spotifyStatus.textContent = "Logged out";
  } catch (error) {
    reportUiError(error.message, error);
  }
});
elements.connectBrowserPlayerButton.addEventListener("click", async () => {
  try {
    await initializeSpotifyPlayer();
    await activateBrowserPlayerIfNeeded();
    await refreshDevices();
    state.spotify.selectedDeviceId = state.spotify.sdkDeviceId;
    await transferPlaybackToDevice(state.spotify.sdkDeviceId, false);
    renderDeviceOptions();
    renderSpotifyControls();
    elements.spotifyStatus.textContent = "Browser player connected";
    savePrefsToStorage();
  } catch (error) {
    reportUiError(error.message, error);
  }
});
elements.refreshDevicesButton.addEventListener("click", () => {
  refreshDevices().catch((error) => reportUiError(error.message, error));
});
elements.refreshPlaylistsButton.addEventListener("click", () => {
  refreshPlaylists().catch((error) => reportUiError(error.message, error));
});
elements.playbackDeviceSelect.addEventListener("change", (event) => {
  state.spotify.selectedDeviceId = event.currentTarget.value;
  savePrefsToStorage();
  renderSpotifyControls();
  renderRuntimeSnapshot();
});
elements.playlistSelect.addEventListener("change", (event) => {
  applyPlaylistToIntervals(event.currentTarget.value).catch((error) => reportUiError(error.message, error));
});
elements.spotifyPlaybackToggle.addEventListener("click", () => {
  state.spotify.playbackCardCollapsed = !state.spotify.playbackCardCollapsed;
  savePrefsToStorage();
  renderSpotifyControls();
});
elements.songSearchBackdrop.addEventListener("click", closeSongSearch);
elements.songSearchClose.addEventListener("click", closeSongSearch);
elements.songSearchForm.addEventListener("submit", (event) => {
  event.preventDefault();
  searchSpotifyCatalog().catch((error) => reportUiError(error.message, error));
});

loadPrefsFromStorage();
state.intervals = createDefaultWorkout(
  Number(elements.totalMinutesInput.value || 30),
  Number(elements.mainIntervalCountInput.value || 4),
);
renderAll();
updateStatusFromQuery();
loadSpotifyStatus();
document.addEventListener("fullscreenchange", () => {
  if (!document.fullscreenElement && state.run.fullscreen) {
    state.run.fullscreen = false;
    syncFullscreenUi();
  }
});
document.addEventListener("mousemove", () => {
  showFullscreenExitButton();
});
document.addEventListener("touchstart", () => {
  showFullscreenExitButton();
}, { passive: true });
document.addEventListener("touchmove", () => {
  showFullscreenExitButton();
}, { passive: true });
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && state.songSearch.open) {
    closeSongSearch();
  }
});
