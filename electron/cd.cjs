// CD come sorgente della musica (solo Windows).
//
// - CD audio: le tracce si leggono "grezze" dal lettore (IOCTL_CDROM_RAW_READ) con
//   un breve script PowerShell e arrivano al lettore audio della console come
//   file WAV in streaming (protocollo tabellone-audio://cd/<lettera>/<traccia>).
//   Windows non lascia suonare direttamente i file .cda.
// - CD dati (MP3 su disco): le canzoni sono normali file, si suonano come quelli
//   della playlist locale.
//
// Il disco si riconosce senza avviare niente di pesante (si elenca la radice del
// lettore); lo script PowerShell parte solo per l'indice del CD (TOC) e per
// leggere una traccia.

const fs = require('node:fs')
const path = require('node:path')
const { spawn } = require('node:child_process')

/** Un settore audio: 2352 byte = 1/75 di secondo di audio 44,1 kHz, 16 bit, stereo. */
const SECTOR_BYTES = 2352
const SECTORS_PER_SECOND = 75
/** Spazio tra l'ultima traccia audio e la sessione dati di un "CD Extra". */
const EXTRA_GAP_SECTORS = 11_400
const AUDIO_FILE = /\.(mp3|wav|ogg|oga|opus|m4a|aac|flac)$/i
/** Numero di "traccia" che indica la fine del disco nell'indice. */
const LEAD_OUT = 170
const MAX_DATA_FILES = 500
const MAX_DATA_DEPTH = 4

const isDriveLetter = (value) => typeof value === 'string' && /^[A-Z]$/.test(value)

// ── Script PowerShell ─────────────────────────────────────────────────────

const CSHARP = `
using System;
using System.IO;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;

public static class Cd {
  [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  static extern SafeFileHandle CreateFile(string name, uint access, uint share, IntPtr security, uint disposition, uint flags, IntPtr template);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool DeviceIoControl(SafeFileHandle handle, uint code, byte[] input, int inputSize, byte[] output, int outputSize, out int returned, IntPtr overlapped);

  static SafeFileHandle Open(string letter) {
    // GENERIC_READ, condiviso con chi altro legge il lettore, OPEN_EXISTING.
    return CreateFile("\\\\\\\\.\\\\" + letter + ":", 0x80000000, 3, IntPtr.Zero, 3, 0, IntPtr.Zero);
  }

  // Una riga per traccia: numero, tipo (1 = dati, 0 = audio), primo settore. L'ultima è la fine del disco (170).
  public static int Toc(string letter) {
    using (var h = Open(letter)) {
      if (h.IsInvalid) return 2;
      var buf = new byte[804];
      int n;
      if (!DeviceIoControl(h, 0x24000, null, 0, buf, buf.Length, out n, IntPtr.Zero)) return 3;
      int first = buf[2], last = buf[3];
      var o = Console.Out;
      for (int i = 0; i <= last - first + 1; i++) {
        int at = 4 + i * 8;
        int number = buf[at + 2];
        int data = (buf[at + 1] & 4) != 0 ? 1 : 0;
        int lba = (buf[at + 5] * 60 + buf[at + 6]) * 75 + buf[at + 7] - 150;
        o.WriteLine("TRACK " + number + " " + data + " " + lba);
      }
      o.Flush();
      return 0;
    }
  }

  // Scrive su stdout i dati PCM grezzi di "count" settori a partire da "lba".
  public static int Read(string letter, int lba, int count) {
    using (var h = Open(letter))
    using (var stdout = Console.OpenStandardOutput()) {
      if (h.IsInvalid) return 2;
      const int step = 8;
      var input = new byte[16];
      var output = new byte[step * 2352];
      for (int done = 0; done < count; done += step) {
        int sectors = Math.Min(step, count - done);
        BitConverter.GetBytes((long)(lba + done) * 2048).CopyTo(input, 0);
        BitConverter.GetBytes((uint)sectors).CopyTo(input, 8);
        BitConverter.GetBytes(2).CopyTo(input, 12); // CDDA
        int n;
        if (!DeviceIoControl(h, 0x2403E, input, input.Length, output, sectors * 2352, out n, IntPtr.Zero)) {
          int error = Marshal.GetLastWin32Error();
          // Disco tolto o lettore non pronto: si smette. Un punto rovinato diventa silenzio.
          if (error == 21 || error == 1112 || error == 55 || error == 1167 || error == 1) return 4;
          Array.Clear(output, 0, output.Length);
        }
        stdout.Write(output, 0, sectors * 2352);
      }
      stdout.Flush();
      return 0;
    }
  }
}
`

/** Comando PowerShell codificato: niente virgolette da proteggere, la lettera è già controllata. */
function powershellArgs(call) {
  const script = `$ProgressPreference='SilentlyContinue'\nAdd-Type -TypeDefinition @'\n${CSHARP}\n'@\nexit (${call})`
  const encoded = Buffer.from(script, 'utf16le').toString('base64')
  return ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded]
}

const powershell = () =>
  path.join(
    process.env.SystemRoot ?? 'C:\\Windows',
    'System32',
    'WindowsPowerShell',
    'v1.0',
    'powershell.exe',
  )

function spawnPowershell(call) {
  return spawn(powershell(), powershellArgs(call), {
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'ignore'],
  })
}

/** Esegue lo script e ne raccoglie l'uscita di testo. */
function runText(call, timeoutMs) {
  return new Promise((resolve, reject) => {
    const child = spawnPowershell(call)
    let out = ''
    const timer = setTimeout(() => {
      child.kill()
      reject(new Error('timeout'))
    }, timeoutMs)
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk) => (out += chunk))
    child.on('error', (error) => {
      clearTimeout(timer)
      reject(error)
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      if (code === 0) resolve(out)
      else reject(new Error(`codice ${code}`))
    })
  })
}

// ── Funzioni pure (provate nei test) ──────────────────────────────────────

/**
 * Tracce audio dall'indice del CD: lunghezza = distanza dalla traccia dopo.
 * @param {string} text uscita dello script: righe "TRACK numero dati primo-settore"
 * @returns {{ n: number, lba: number, sectors: number, seconds: number }[]}
 */
function parseToc(text) {
  const rows = []
  for (const line of String(text).split(/\r?\n/)) {
    const m = /^TRACK (\d+) ([01]) (-?\d+)$/.exec(line.trim())
    if (m) rows.push({ n: Number(m[1]), data: m[2] === '1', lba: Number(m[3]) })
  }
  const tracks = []
  rows.forEach((row, i) => {
    const next = rows[i + 1]
    if (row.data || !next) return
    // Dopo l'ultima traccia audio di un CD Extra c'è la pausa prima dei dati.
    const sectors = next.lba - row.lba - (next.data && next.n !== LEAD_OUT ? EXTRA_GAP_SECTORS : 0)
    if (sectors > 0) {
      tracks.push({
        n: row.n,
        lba: row.lba,
        sectors,
        seconds: Math.round(sectors / SECTORS_PER_SECOND),
      })
    }
  })
  return tracks
}

/** Intestazione WAV (PCM 44,1 kHz, 16 bit, stereo) per `sectors` settori di audio. */
function wavHeader(sectors) {
  const dataBytes = sectors * SECTOR_BYTES
  const h = Buffer.alloc(44)
  h.write('RIFF', 0, 'ascii')
  h.writeUInt32LE(36 + dataBytes, 4)
  h.write('WAVEfmt ', 8, 'ascii')
  h.writeUInt32LE(16, 16)
  h.writeUInt16LE(1, 20) // PCM
  h.writeUInt16LE(2, 22) // stereo
  h.writeUInt32LE(44_100, 24)
  h.writeUInt32LE(44_100 * 4, 28)
  h.writeUInt16LE(4, 32)
  h.writeUInt16LE(16, 34)
  h.write('data', 36, 'ascii')
  h.writeUInt32LE(dataBytes, 40)
  return h
}

/** Numeri di traccia dai nomi dei file della radice di un CD audio (Track01.cda…). */
function audioTrackNumbers(names) {
  return names
    .map((name) => /^Track(\d+)\.cda$/i.exec(name))
    .flatMap((m) => (m ? [Number(m[1])] : []))
    .sort((a, b) => a - b)
}

// ── Lettori e dischi ──────────────────────────────────────────────────────

/** @type {string[] | null} */
let drivesCache = null
let drivesAt = 0
/** Dopo questo tempo l'elenco dei lettori si rilegge: uno USB si può collegare dopo. */
const DRIVES_TTL_MS = 15_000
/** Indice dell'ultimo CD audio letto, per lettera: serve a far partire le tracce. */
const tocCache = new Map()
/** Elenco dei file dell'ultimo CD dati, per non rileggere il disco a ogni controllo. */
const dataCache = new Map()

/** Lettere dei lettori CD/DVD, ricordate per poco per non avviare PowerShell a ogni controllo. */
async function findDrives() {
  if (drivesCache && Date.now() - drivesAt < DRIVES_TTL_MS) return drivesCache
  try {
    const script = `[System.IO.DriveInfo]::GetDrives() | Where-Object { $_.DriveType -eq 'CDRom' } | ForEach-Object { $_.Name.Substring(0,1) }`
    const out = await new Promise((resolve, reject) => {
      const child = spawn(powershell(), ['-NoProfile', '-NonInteractive', '-Command', script], {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'ignore'],
      })
      let text = ''
      const timer = setTimeout(() => {
        child.kill()
        reject(new Error('timeout'))
      }, 15_000)
      child.stdout.setEncoding('utf8')
      child.stdout.on('data', (chunk) => (text += chunk))
      child.on('error', reject)
      child.on('close', () => {
        clearTimeout(timer)
        resolve(text)
      })
    })
    drivesCache = String(out)
      .split(/\r?\n/)
      .map((s) => s.trim().toUpperCase())
      .filter(isDriveLetter)
  } catch {
    drivesCache = []
  }
  drivesAt = Date.now()
  return drivesCache
}

/** File audio su un CD dati (sottocartelle comprese, con un tetto). */
async function dataFiles(root) {
  /** @type {string[]} */
  const found = []
  async function walk(dir, depth) {
    if (found.length >= MAX_DATA_FILES) return
    let entries
    try {
      entries = await fs.promises.readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    entries.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))
    for (const entry of entries) {
      if (found.length >= MAX_DATA_FILES) return
      const full = path.join(dir, entry.name)
      if (entry.isFile() && AUDIO_FILE.test(entry.name)) found.push(full)
      else if (entry.isDirectory() && depth < MAX_DATA_DEPTH) await walk(full, depth + 1)
    }
  }
  await walk(root, 0)
  return found
}

/**
 * Guarda se in un lettore c'è un disco con musica.
 * @typedef {{ state: 'ok', drive: string, kind: 'audio' | 'data', signature: string,
 *   tracks: { n: number, name: string, seconds: number, path?: string }[] }
 *   | { state: 'unsupported' | 'noDrive' | 'none' | 'unreadable' }} CdScan
 * @returns {Promise<CdScan>}
 */
async function scan() {
  if (process.platform !== 'win32') return { state: 'unsupported' }
  const drives = await findDrives()
  if (!drives.length) return { state: 'noDrive' }
  let unreadable = false
  for (const drive of drives) {
    let names
    try {
      names = await fs.promises.readdir(`${drive}:\\`)
    } catch {
      continue // lettore vuoto o non pronto
    }
    const numbers = audioTrackNumbers(names)
    if (numbers.length) {
      const signature = `audio:${drive}:${numbers.join(',')}`
      let toc = tocCache.get(drive)
      if (!toc || toc.signature !== signature) {
        try {
          const tracks = parseToc(await runText(`[Cd]::Toc('${drive}')`, 30_000)).filter((t) =>
            numbers.includes(t.n),
          )
          toc = { signature, tracks }
        } catch {
          toc = { signature, tracks: [] }
        }
        tocCache.set(drive, toc)
      }
      if (!toc.tracks.length) {
        unreadable = true
        continue
      }
      return {
        state: 'ok',
        drive,
        kind: 'audio',
        signature,
        tracks: toc.tracks.map((t) => ({ n: t.n, name: '', seconds: t.seconds })),
      }
    }
    const key = names.join('|')
    let files = dataCache.get(drive)?.key === key ? dataCache.get(drive).files : null
    if (!files) {
      files = await dataFiles(`${drive}:\\`)
      dataCache.set(drive, { key, files })
    }
    if (files.length) {
      return {
        state: 'ok',
        drive,
        kind: 'data',
        signature: `data:${drive}:${files.length}:${files[0]}:${files[files.length - 1]}`,
        tracks: files.map((file, i) => ({
          n: i + 1,
          name: path.basename(file),
          seconds: 0,
          path: file,
        })),
      }
    }
  }
  return { state: unreadable ? 'unreadable' : 'none' }
}

/**
 * Risposta HTTP con la traccia in WAV. Si risponde solo quando arrivano i primi
 * dati: se il lettore non risponde, l'errore è subito chiaro al lettore audio.
 * @param {string} drive
 * @param {number} number
 * @returns {Promise<Response>}
 */
async function trackResponse(drive, number) {
  if (process.platform !== 'win32' || !isDriveLetter(drive)) {
    return new Response('Non trovato', { status: 404 })
  }
  const toc = tocCache.get(drive)
  const track = toc?.tracks.find((t) => t.n === number)
  if (!track) return new Response('Non trovato', { status: 404 })

  const child = spawnPowershell(`[Cd]::Read('${drive}', ${track.lba}, ${track.sectors})`)
  const first = await new Promise((resolve) => {
    child.stdout.once('data', (chunk) => {
      // Si ferma subito: il resto si legge solo quando il lettore audio lo chiede.
      child.stdout.pause()
      resolve(chunk)
    })
    child.once('close', () => resolve(null))
    child.once('error', () => resolve(null))
  })
  if (!first) {
    child.kill()
    return new Response('Disco non leggibile', { status: 503 })
  }

  let stopped = false
  const body = new ReadableStream(
    {
      start(controller) {
        controller.enqueue(new Uint8Array(wavHeader(track.sectors)))
        controller.enqueue(new Uint8Array(first))
        child.stdout.on('data', (chunk) => {
          if (stopped) return
          controller.enqueue(new Uint8Array(chunk))
          if (controller.desiredSize !== null && controller.desiredSize <= 0) child.stdout.pause()
        })
        child.on('close', (code) => {
          if (stopped) return
          stopped = true
          try {
            // Lettura interrotta (disco tolto): il flusso si chiude in errore.
            if (code === 0) controller.close()
            else controller.error(new Error('Lettura del CD interrotta'))
          } catch {
            // già chiuso
          }
        })
      },
      pull() {
        child.stdout.resume()
      },
      cancel() {
        stopped = true
        child.kill()
      },
    },
    new ByteLengthQueuingStrategy({ highWaterMark: 1 << 20 }),
  )
  return new Response(body, {
    headers: {
      'Content-Type': 'audio/wav',
      'Content-Length': String(44 + track.sectors * SECTOR_BYTES),
      'Accept-Ranges': 'none',
    },
  })
}

module.exports = {
  audioTrackNumbers,
  isDriveLetter,
  parseToc,
  scan,
  trackResponse,
  wavHeader,
}
