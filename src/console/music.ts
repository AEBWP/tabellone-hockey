import type { CdScan } from '../shared/desktop'
import type { SoundSnapshot } from './sound-events'

/** Musica negli intervalli: le decisioni, separate dalla riproduzione vera e propria. */

export interface MusicTrack {
  id: string
  name: string
  /** Dove sta il file sul disco. Il programma tiene solo questo riferimento, non una copia. */
  path: string | null
  seconds: number
  /** Indirizzo da suonare al posto del file (tracce di un CD audio). Solo in memoria. */
  url?: string
}

export interface MusicSettings {
  /** Musica negli intervalli sì o no. */
  enabled: boolean
  /** A tempo fermo: alla ripartenza la traccia va in pausa e al prossimo stop continua, invece di cambiarla. */
  continueTrack: boolean
  /** 0–100, in proporzione al volume generale. */
  volume: number
  tracks: MusicTrack[]
  /** Ultimo brano partito: il prossimo è sempre un altro, anche dopo un riavvio. */
  lastId: string | null
  /** Brani già sentiti nel giro in corso dell'ordine casuale. */
  played: string[]
}

export const DEFAULT_MUSIC: MusicSettings = {
  enabled: true,
  continueTrack: true,
  volume: 70,
  tracks: [],
  lastId: null,
  played: [],
}

/**
 * - `start`: parte l'intervallo (dopo la sirena di fine periodo);
 * - `pause`: il tempo si è fermato a gioco in corso (arbitro, timeout, infortunio…):
 *   la musica parte dopo `PAUSE_DELAY_MS`;
 * - `stop`: finito l'intervallo, la musica sfuma;
 * - `resume`: il tempo è ripartito, la musica si ferma subito (nessuna attesa).
 */
export type MusicEvent = 'start' | 'pause' | 'stop' | 'resume'

/** Dallo stop del tempo alla musica: il tempo di vedere se riparte subito. */
export const PAUSE_DELAY_MS = 2_000

type MusicState = Pick<SoundSnapshot, 'phase'> & Partial<Pick<SoundSnapshot, 'clockRunning'>>

/** Cosa deve fare la musica passando dallo stato `prev` allo stato `cur`. */
export function musicEvent(prev: MusicState, cur: MusicState): MusicEvent | null {
  if (prev.phase === 'play' && cur.phase === 'intermission') return 'start'
  // Intervallo finito, saltato o annullato con una correzione.
  if (prev.phase === 'intermission' && cur.phase !== 'intermission') return 'stop'
  // Si comincia a giocare: vincono le regole della partita, anche sulla musica
  // fatta partire a mano nell'attesa.
  if (prev.phase === 'ready' && cur.phase === 'play') return 'resume'
  // Tempo fermato o ripartito durante il periodo. La fine del periodo ha già il suo caso.
  if (prev.phase === 'play' && cur.phase === 'play') {
    if (prev.clockRunning && cur.clockRunning === false) return 'pause'
    if (prev.clockRunning === false && cur.clockRunning) return 'resume'
  }
  return null
}

/**
 * La traccia da far partire: mai quella partita per ultima, se ce n'è un'altra.
 * Le tracce in `unavailable` (file non raggiungibili) si saltano.
 */
export function pickNext(
  settings: Pick<MusicSettings, 'tracks' | 'lastId' | 'played'>,
  unavailable: ReadonlySet<string> = new Set(),
  random: () => number = Math.random,
): { id: string; played: string[] } | null {
  const { tracks: all, lastId } = settings
  const tracks = all.filter((t) => !unavailable.has(t.id))
  if (!tracks.length) return null
  const heard = new Set(settings.played)
  let played = settings.played.filter((id) => tracks.some((t) => t.id === id))
  let pool = tracks.filter((t) => !heard.has(t.id))
  if (!pool.length) {
    // Giro finito: se ne comincia un altro senza ripetere subito l'ultima traccia.
    played = []
    pool = tracks.length > 1 ? tracks.filter((t) => t.id !== lastId) : tracks
  }
  const id = pool[Math.floor(random() * pool.length)].id
  return { id, played: [...played, id] }
}

const AUDIO_NAME = /\.(mp3|wav|ogg|oga|opus|m4a|aac|flac|webm)$/i

/** Tra i file trascinati possono capitare anche copertine, cartelle e altro. */
export function isAudioFile(file: { name: string; type: string }): boolean {
  return file.type.startsWith('audio/') || AUDIO_NAME.test(file.name)
}

function cleanTracks(value: unknown): MusicTrack[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((t: Partial<MusicTrack> | null) =>
    typeof t?.id === 'string' && typeof t.name === 'string'
      ? [
          {
            id: t.id,
            name: t.name,
            path: typeof t.path === 'string' ? t.path : null,
            seconds: Number(t.seconds) || 0,
          },
        ]
      : [],
  )
}

/** Impostazioni lette dal disco: quello che non torna si rimette al valore iniziale. */
export function cleanMusicSettings(raw: unknown): MusicSettings {
  const saved = (raw && typeof raw === 'object' ? raw : {}) as Partial<MusicSettings>
  const volume = Number(saved.volume)
  return {
    enabled: typeof saved.enabled === 'boolean' ? saved.enabled : DEFAULT_MUSIC.enabled,
    volume: Number.isFinite(volume) ? Math.min(100, Math.max(0, volume)) : DEFAULT_MUSIC.volume,
    continueTrack:
      typeof saved.continueTrack === 'boolean' ? saved.continueTrack : DEFAULT_MUSIC.continueTrack,
    tracks: cleanTracks(saved.tracks),
    lastId: typeof saved.lastId === 'string' ? saved.lastId : null,
    played: Array.isArray(saved.played)
      ? saved.played.filter((id): id is string => typeof id === 'string')
      : [],
  }
}

/**
 * Le tracce di un CD come playlist temporanea. Mai salvata: sparisce con il disco.
 * @param trackName nome delle tracce di un CD audio, che non hanno un titolo
 */
export function cdPlaylist(
  scan: Extract<CdScan, { state: 'ok' }>,
  trackName: (n: number) => string,
): MusicTrack[] {
  return scan.tracks.map((track) =>
    scan.kind === 'audio'
      ? {
          id: `cd:${scan.drive}:${track.n}`,
          name: trackName(track.n),
          path: null,
          seconds: track.seconds,
          url: `tabellone-audio://cd/${scan.drive}/${track.n}`,
        }
      : {
          id: `cd:${scan.drive}:${track.n}`,
          name: track.name,
          path: track.path ?? null,
          seconds: track.seconds,
        },
  )
}

/** Le tracce del CD hanno l'id che comincia così: non vanno mai confuse con la playlist locale. */
export const isCdTrackId = (id: string): boolean => id.startsWith('cd:')
