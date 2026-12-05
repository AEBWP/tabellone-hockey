import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'

const require = createRequire(import.meta.url)
const { audioTrackNumbers, isDriveLetter, parseToc, wavHeader } = require('./cd.cjs')

describe('CD come sorgente della musica', () => {
  it('riconosce le tracce dal nome dei file del disco', () => {
    expect(audioTrackNumbers(['Track10.cda', 'track02.CDA', 'Track01.cda', 'autorun.inf'])).toEqual(
      [1, 2, 10],
    )
    expect(audioTrackNumbers(['canzone.mp3'])).toEqual([])
  })

  it("durata di ogni traccia dall'indice del disco", () => {
    const toc = 'TRACK 1 0 0\nTRACK 2 0 15000\nTRACK 170 1 30000\n'
    expect(parseToc(toc)).toEqual([
      { n: 1, lba: 0, sectors: 15000, seconds: 200 },
      { n: 2, lba: 15000, sectors: 15000, seconds: 200 },
    ])
  })

  it("CD Extra: la sessione dati non entra nell'ultima traccia audio", () => {
    const toc = 'TRACK 1 0 0\nTRACK 2 1 26400\nTRACK 170 1 50000\n'
    expect(parseToc(toc)).toEqual([{ n: 1, lba: 0, sectors: 15000, seconds: 200 }])
  })

  it('indice illeggibile: nessuna traccia', () => {
    expect(parseToc('')).toEqual([])
    expect(parseToc('errore\nTRACK x')).toEqual([])
  })

  it('intestazione WAV da 44,1 kHz, 16 bit, stereo', () => {
    const h = wavHeader(75) as Buffer
    expect(h).toHaveLength(44)
    expect(h.toString('ascii', 0, 4)).toBe('RIFF')
    expect(h.toString('ascii', 8, 12)).toBe('WAVE')
    expect(h.readUInt32LE(24)).toBe(44_100)
    expect(h.readUInt16LE(34)).toBe(16)
    expect(h.readUInt32LE(40)).toBe(75 * 2352)
    expect(h.readUInt32LE(4)).toBe(36 + 75 * 2352)
  })

  it('la lettera del lettore è una sola lettera maiuscola', () => {
    expect(isDriveLetter('D')).toBe(true)
    for (const bad of ['d', 'DD', "D'; calc", '', undefined, 4])
      expect(isDriveLetter(bad)).toBe(false)
  })
})
