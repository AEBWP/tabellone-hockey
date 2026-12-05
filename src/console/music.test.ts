import { describe, expect, it } from 'vitest'
import { apply, createGame, deriveView, type Command, type GameState } from '../engine'
import {
  cdPlaylist,
  cleanMusicSettings,
  isCdTrackId,
  isAudioFile,
  musicEvent,
  PAUSE_DELAY_MS,
  pickNext,
  type MusicEvent,
  type MusicTrack,
} from './music'
import { snapshot } from './sound-events'

const tracks: MusicTrack[] = ['a', 'b', 'c'].map((id) => ({
  id,
  name: `${id}.mp3`,
  path: `D:\\musica\\${id}.mp3`,
  seconds: 60,
}))
const none = new Set<string>()

describe('quando parte la musica', () => {
  function session() {
    let state: GameState = createGame()
    let now = 1_000_000
    let prev = snapshot(state, deriveView(state, now))
    const heard: MusicEvent[] = []
    const check = () => {
      const cur = snapshot(state, deriveView(state, now))
      const event = musicEvent(prev, cur)
      // Il via della partita ha il suo test: qui interessano gli eventi durante il gioco.
      if (event && prev.phase !== 'ready') heard.push(event)
      prev = cur
    }
    const run = (c: Command) => {
      state = apply(state, c, now)
      check()
    }
    return {
      heard,
      /** Gioca il periodo fino alla fine, chiudendolo col comando della console. */
      playPeriod() {
        run({ type: 'startClock' })
        now += 1_000
        run({ type: 'endPeriod' })
      },
      skipBreak() {
        run({ type: 'endIntermission' })
      },
      start() {
        now += 1_000
        run({ type: 'startClock' })
      },
      stopClock() {
        now += 5_000
        run({ type: 'stopClock' })
      },
      timeout() {
        now += 5_000
        run({ type: 'timeout', team: 'home' })
      },
      get phase() {
        return prev.phase
      },
    }
  }

  it('a fine periodo parte e a fine intervallo si ferma', () => {
    const s = session()
    s.playPeriod()
    expect(s.phase).toBe('intermission')
    expect(s.heard).toEqual(['start'])
    s.skipBreak()
    expect(s.heard).toEqual(['start', 'stop'])
  })

  it('parte a ogni intervallo, non solo al primo', () => {
    const s = session()
    s.playPeriod()
    s.skipBreak()
    s.playPeriod()
    expect(s.phase).toBe('intermission')
    expect(s.heard).toEqual(['start', 'stop', 'start'])
  })

  it('una correzione che riporta in gioco ferma la musica', () => {
    expect(musicEvent({ phase: 'intermission' }, { phase: 'play' })).toBe('stop')
  })

  it('il via della partita ferma la musica fatta partire a mano nell’attesa', () => {
    expect(musicEvent({ phase: 'ready' }, { phase: 'play' })).toBe('resume')
    expect(musicEvent({ phase: 'ready' }, { phase: 'ready' })).toBeNull()
  })

  it('riaprendo la console a intervallo in corso non riparte', () => {
    expect(musicEvent({ phase: 'intermission' }, { phase: 'intermission' })).toBeNull()
  })

  it('a tempo fermato in partita parte la pausa, e si ferma quando il tempo riparte', () => {
    const s = session()
    s.start()
    s.stopClock()
    expect(s.heard).toEqual(['pause'])
    s.start()
    expect(s.heard).toEqual(['pause', 'resume'])
  })

  it('ogni stop è una pausa, anche i successivi', () => {
    const s = session()
    s.start()
    s.stopClock()
    s.start()
    s.stopClock()
    expect(s.heard).toEqual(['pause', 'resume', 'pause'])
  })

  it('il primo avvio del tempo, o dopo un intervallo, non ferma niente', () => {
    const s = session()
    s.start()
    // Il via della partita ferma la musica messa a mano nell'attesa.
    expect(s.heard).toEqual([])
    s.playPeriod()
    s.skipBreak()
    s.start()
    expect(s.heard).toEqual(['start', 'stop'])
  })

  it('fine periodo: solo la musica dell’intervallo, non anche quella della pausa', () => {
    const s = session()
    s.start()
    s.playPeriod()
    expect(s.heard).toEqual(['start'])
  })

  it('il timeout ferma il tempo: la musica parte come per ogni stop', () => {
    const s = session()
    s.start()
    s.timeout()
    expect(s.heard).toEqual(['pause'])
  })

  it('la pausa parte 2 secondi dopo lo stop', () => {
    expect(PAUSE_DELAY_MS).toBe(2_000)
  })
})

describe('quale brano parte', () => {
  const base = { tracks, lastId: null, played: [] }

  it('la prima volta sceglie a caso tra tutte, non sempre la prima', () => {
    expect(pickNext(base, none, () => 0)?.id).toBe('a')
    expect(pickNext(base, none, () => 0.99)?.id).toBe('c')
  })

  it('elenco vuoto: nessun brano', () => {
    expect(pickNext({ ...base, tracks: [] })).toBeNull()
  })

  it('casuale: li fa sentire tutti prima di ripeterne uno', () => {
    let state = base as Parameters<typeof pickNext>[0]
    const heard: string[] = []
    for (let i = 0; i < 3; i++) {
      const next = pickNext(state, none, () => 0.5)!
      heard.push(next.id)
      state = { ...state, lastId: next.id, played: next.played }
    }
    expect([...heard].sort()).toEqual(['a', 'b', 'c'])
  })

  it('casuale: il giro nuovo non comincia con l’ultimo brano', () => {
    for (const r of [0, 0.5, 0.99]) {
      const next = pickNext({ ...base, lastId: 'b', played: ['a', 'b', 'c'] }, none, () => r)!
      expect(next.id).not.toBe('b')
      expect(next.played).toEqual([next.id])
    }
  })

  it('le tracce non raggiungibili si saltano', () => {
    expect(pickNext(base, new Set(['a', 'c']))?.id).toBe('b')
    expect(pickNext(base, new Set(['a', 'b', 'c']))).toBeNull()
  })

  it('non ripete una traccia finché non sono state suonate tutte', () => {
    let state = { ...base } as Parameters<typeof pickNext>[0]
    for (const r of [0.9, 0.1, 0.5, 0.3, 0.7, 0.2]) {
      const heard: string[] = []
      for (let i = 0; i < 3; i++) {
        const next = pickNext(state, none, () => r)!
        heard.push(next.id)
        state = { ...state, lastId: next.id, played: next.played }
      }
      expect([...heard].sort()).toEqual(['a', 'b', 'c'])
    }
  })

  it('un solo brano si può ripetere', () => {
    const one = { ...base, tracks: [tracks[0]], lastId: 'a' }
    expect(pickNext(one)?.id).toBe('a')
    expect(pickNext({ ...one, played: ['a'] })?.id).toBe('a')
  })
})

describe('file e impostazioni', () => {
  it('nelle cartelle prende solo i file audio', () => {
    expect(isAudioFile({ name: 'Brano.MP3', type: '' })).toBe(true)
    expect(isAudioFile({ name: 'x', type: 'audio/ogg' })).toBe(true)
    expect(isAudioFile({ name: 'copertina.jpg', type: 'image/jpeg' })).toBe(false)
  })

  it('valori rovinati tornano a quelli iniziali', () => {
    const clean = cleanMusicSettings({
      volume: 400,
      tracks: [{ id: 'a', name: 'a.mp3' }, { id: 3 }, null],
      played: ['a', 1],
    })
    expect(clean.volume).toBe(100)
    expect(clean.tracks).toEqual([{ id: 'a', name: 'a.mp3', path: null, seconds: 0 }])
    expect(clean.played).toEqual(['a'])
    expect(cleanMusicSettings(null).enabled).toBe(true)
  })
})

describe('playlist temporanea dal CD', () => {
  it('CD audio: tracce con indirizzo proprio, senza file', () => {
    const list = cdPlaylist(
      {
        state: 'ok',
        drive: 'E',
        kind: 'audio',
        signature: 'x',
        tracks: [
          { n: 1, name: '', seconds: 200 },
          { n: 2, name: '', seconds: 180 },
        ],
      },
      (n) => `Traccia ${n}`,
    )
    expect(list.map((t) => t.name)).toEqual(['Traccia 1', 'Traccia 2'])
    expect(list[1]).toMatchObject({
      id: 'cd:E:2',
      path: null,
      url: 'tabellone-audio://cd/E/2',
      seconds: 180,
    })
    expect(list.every((t) => isCdTrackId(t.id))).toBe(true)
  })

  it('CD dati: file normali del disco', () => {
    const list = cdPlaylist(
      {
        state: 'ok',
        drive: 'D',
        kind: 'data',
        signature: 'y',
        tracks: [{ n: 1, name: 'a.mp3', seconds: 0, path: 'D:\\a.mp3' }],
      },
      (n) => `Traccia ${n}`,
    )
    expect(list).toEqual([{ id: 'cd:D:1', name: 'a.mp3', path: 'D:\\a.mp3', seconds: 0 }])
  })

  it('le tracce del CD non finiscono mai nelle impostazioni salvate', () => {
    const saved = cleanMusicSettings({
      tracks: [{ id: 'cd:E:1', name: 'x', path: null, url: 'u' }],
    })
    expect(saved.tracks[0]).not.toHaveProperty('url')
    expect(isCdTrackId('abc')).toBe(false)
  })
})
