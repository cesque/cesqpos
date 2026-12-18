import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import sharp from 'sharp'

const PRINTER_WIDTH = 512
const CONTENT_WIDTH = 384
const CLIENT = 'cesqpos'
const API_URL =
    `https://www.barbershoptags.com/api.php?Collection=classic&Sortby=Classic&n=125&client=${CLIENT}` +
    `&fldlist=id,Title,Arranger,SheetMusic,Classic`

const OUT_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'processed')

/*
    a varied sample of the classic booklet: short singles, a 256-colour gif,
    typical singles, and the shortest / tallest two-system tags.
*/
const SAMPLE_IDS = new Set([
    9,   // lonely for you am i — shortest single
    1,   // smile — typical single
    10,  // way down south — 256-colour palette
    22,  // cry
    27,  // lida rose
    2,   // i love to sing 'em — two-system
    13,  // flower from an old bouquet — two-system
    39,  // run, run, run — tall two-system
    59,  // friends — tallest two-system
])

// one tag from outside the classic booklet, drawn at random from gif/png/jpg listings
const EXTRA_IDS = new Set([
    6060, // this i swear by the stars — 4-part png, 2154x777
])

const INK_CROP = 200
const STAFF_LINE_INK = 0.5
const CROP_PAD = 6
const MIN_STAFF_SPACING = 4
const MAX_STAFF_SPACING = 10
const EMPTY_ROW = 0.012
const CONTENT_GAP = 8
const CREDIT_CROP_MIN = 0.55
const FOOTER_SPLIT = 0.55
const FOOTER_LEFT_MAX = 0.02
const FOOTER_RIGHT_MIN = 0.02
const FOOTER_MIN_LINES = 2
const FOOTER_MIN_HEIGHT = 14
const HYSTERESIS_STRONG = 20
const HYSTERESIS_WEAK = 14
const STAFF_LINE_WIDTH = 2
const THIN_RUN_MAX = 3

type Tag = {
    id: number
    title: string
    arranger: string
    classic: string
    sheetMusic: string
}

type GrayImage = {
    width: number
    height: number
    data: Uint8Array
}

type Band = {
    y0: number
    y1: number
    droppedCredits?: CreditHit[]
}

type CreditHit = {
    y0: number
    y1: number
    score: number
}

type BandLayout = {
    y0: number
    y1: number
    ink: number
    coverage: number
    span: number
    left: number
    mid: number
    right: number
}

async function main() {
    await fs.mkdir(OUT_DIR, { recursive: true })

    const xml = await fetchText(API_URL)
    const tags = parseTags(xml).filter(tag => SAMPLE_IDS.has(tag.id))

    if (tags.length !== SAMPLE_IDS.size) {
        const found = new Set(tags.map(tag => tag.id))
        const missing = [...SAMPLE_IDS].filter(id => !found.has(id))
        console.warn(`missing sample ids: ${missing.join(', ')}`)
    }

    for (const id of EXTRA_IDS) {
        const extra = parseTags(await fetchText(tagByIdUrl(id)))
        if (!extra.length) {
            console.warn(`missing extra id: ${id}`)
            continue
        }
        tags.push(...extra)
    }

    tags.sort((a, b) => Number(a.classic) - Number(b.classic) || a.id - b.id)

    for (const tag of tags) {
        try {
            await processTag(tag)
        } catch (error) {
            console.error(`failed ${tag.id} ${tag.title}:`, error)
        }
    }
}

async function processTag(tag: Tag) {
    if (!tag.sheetMusic) {
        console.warn(`skip ${tag.id}: no sheet music`)
        return
    }

    const source = await fetchBuffer(tag.sheetMusic)
    if (source.subarray(0, 4).toString() === '%PDF') {
        console.warn(`skip ${tag.id} ${tag.title}: pdf not handled yet`)
        return
    }

    const gray = await loadGray(source)
    const bands = findSystemBands(gray)

    console.log(
        `${tagPrefix(tag)} ${tag.title}: ${gray.width}x${gray.height}` +
        ` → ${bands.length} system(s)`,
    )

    for (let i = 0; i < bands.length; i++) {
        const band = bands[i]
        if (!band) continue

        if (band.droppedCredits?.length) {
            console.log(
                `  dropped credits ${band.droppedCredits
                    .map(hit => `${hit.y0}-${hit.y1} (${hit.score.toFixed(2)})`)
                    .join(', ')}`,
            )
        }

        const slice = cropWhitespace(extractBand(gray, band))
        const printReady = await rotateScaleThreshold(slice)
        const suffix = bands.length === 1 ? '' : `-${String.fromCharCode(97 + i)}`
        const filename = `${tagPrefix(tag)}-${slug(tag.title)}${suffix}.png`
        const dest = path.join(OUT_DIR, filename)

        await sharp(Buffer.from(printReady.data), {
            raw: { width: printReady.width, height: printReady.height, channels: 1 },
        })
            .png()
            .toFile(dest)

        console.log(`  wrote ${filename} (${printReady.width}x${printReady.height})`)
    }
}

async function loadGray(buffer: Buffer): Promise<GrayImage> {
    const { data, info } = await sharp(buffer)
        .rotate()
        .grayscale()
        .raw()
        .toBuffer({ resolveWithObject: true })

    return { width: info.width, height: info.height, data: new Uint8Array(data) }
}

function cropWhitespace(image: GrayImage): GrayImage {
    const { width, height, data } = image
    let minX = width
    let minY = height
    let maxX = -1
    let maxY = -1

    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const value = data[y * width + x] ?? 255
            if (value >= INK_CROP) continue
            if (x < minX) minX = x
            if (x > maxX) maxX = x
            if (y < minY) minY = y
            if (y > maxY) maxY = y
        }
    }

    if (maxX < 0) return image

    const x0 = Math.max(0, minX - CROP_PAD)
    const y0 = Math.max(0, minY - CROP_PAD)
    const x1 = Math.min(width, maxX + 1 + CROP_PAD)
    const y1 = Math.min(height, maxY + 1 + CROP_PAD)

    return extractBand(image, { y0, y1 }, x0, x1)
}

function rowInk(image: GrayImage, limit: number): number[] {
    const { width, height, data } = image
    const rows: number[] = []
    for (let y = 0; y < height; y++) {
        let ink = 0
        for (let x = 0; x < width; x++) {
            if ((data[y * width + x] ?? 255) < limit) ink++
        }
        rows.push(ink / width)
    }
    return rows
}

type Staff = {
    y0: number
    y1: number
}

function findStaffs(image: GrayImage): Staff[] {
    const rows = rowInk(image, INK_CROP)
    // collapse thick staff lines to one peak so hi-res pngs still group as 5 lines
    const lineRows = collapseInkLines(rows, STAFF_LINE_INK)
    const maxSpacing = Math.max(MAX_STAFF_SPACING, Math.floor(image.height / 10))

    const staves: Staff[] = []
    let i = 0
    while (i + 4 < lineRows.length) {
        const group = lineRows.slice(i, i + 5)
        const spacings = [1, 2, 3, 4].map(k => (group[k] ?? 0) - (group[k - 1] ?? 0))
        const mean = spacings.reduce((a, b) => a + b, 0) / spacings.length
        const slop = Math.max(2, Math.round(mean * 0.15))
        const even = spacings.every(space => Math.abs(space - mean) <= slop)
        if (even && mean >= MIN_STAFF_SPACING && mean <= maxSpacing) {
            staves.push({ y0: group[0] ?? 0, y1: group[4] ?? 0 })
            i += 5
        } else {
            i++
        }
    }

    return staves
}

function collapseInkLines(rows: number[], minInk: number): number[] {
    const lines: number[] = []
    let y = 0
    while (y < rows.length) {
        if ((rows[y] ?? 0) < minInk) {
            y++
            continue
        }
        let y1 = y
        let best = y
        let bestInk = rows[y] ?? 0
        while (y1 + 1 < rows.length && (rows[y1 + 1] ?? 0) >= minInk) {
            y1++
            if ((rows[y1] ?? 0) > bestInk) {
                best = y1
                bestInk = rows[y1] ?? 0
            }
        }
        lines.push(best)
        y = y1 + 1
    }
    return lines
}

function findContentBands(rows: number[]): Band[] {
    const bands: Band[] = []
    let i = 0
    while (i < rows.length) {
        if ((rows[i] ?? 0) < EMPTY_ROW) {
            i++
            continue
        }
        let j = i
        let lastInk = i
        while (j < rows.length) {
            if ((rows[j] ?? 0) >= EMPTY_ROW) {
                lastInk = j
                j++
                continue
            }
            let gap = 0
            while (j + gap < rows.length && (rows[j + gap] ?? 0) < EMPTY_ROW) gap++
            if (gap >= CONTENT_GAP) break
            j += gap
        }
        bands.push({ y0: i, y1: lastInk + 1 })
        i = lastInk + 1
    }
    return bands
}

function measureBand(image: GrayImage, band: Band, rows: number[]): BandLayout {
    const height = Math.max(1, band.y1 - band.y0)
    const ink = rows.slice(band.y0, band.y1).reduce((sum, row) => sum + row, 0) / height
    const cols = new Array<number>(image.width).fill(0)
    for (let y = band.y0; y < band.y1; y++) {
        for (let x = 0; x < image.width; x++) {
            if ((image.data[y * image.width + x] ?? 255) < INK_CROP) cols[x]++
        }
    }

    let left = 0
    let mid = 0
    let right = 0
    let active = 0
    let minX = image.width
    let maxX = 0
    const third = Math.floor(image.width / 3)
    for (let x = 0; x < image.width; x++) {
        const col = (cols[x] ?? 0) / height
        if (x < third) left += col
        else if (x < third * 2) mid += col
        else right += col
        if (col <= 0.02) continue
        active++
        if (x < minX) minX = x
        if (x > maxX) maxX = x
    }

    const mass = left + mid + right || 1
    return {
        y0: band.y0,
        y1: band.y1,
        ink,
        coverage: active / image.width,
        span: minX < maxX ? (maxX - minX) / image.width : 0,
        left: left / mass,
        mid: mid / mass,
        right: right / mass,
    }
}

function creditConfidence(
    layout: BandLayout,
    staves: Staff[],
    imageHeight: number,
    rows: number[],
): number {
    if (layout.ink < 0.008) return 0
    // lyric extenders are near-full-width ink; credits never are
    if (fatInkIn(rows, layout.y0, layout.y1) || fatInkTowardStaff(layout, staves, rows)) return 0

    for (let i = 0; i + 1 < staves.length; i += 2) {
        const top = staves[i]
        const bottom = staves[i + 1]
        if (top && bottom && layout.y0 >= top.y1 && layout.y1 <= bottom.y0) return 0
    }
    for (const staff of staves) {
        if (layout.y0 <= staff.y1 && layout.y1 >= staff.y0) return 0
    }

    const staffHeight = staves[0]
        ? Math.max(12, staves[0].y1 - staves[0].y0)
        : Math.max(12, Math.round(imageHeight / 10))
    let dist = Infinity
    for (const staff of staves) {
        if (layout.y1 <= staff.y0) dist = Math.min(dist, staff.y0 - layout.y1)
        else if (layout.y0 >= staff.y1) dist = Math.min(dist, layout.y0 - staff.y1)
    }
    if (!Number.isFinite(dist)) dist = Math.min(layout.y0, imageHeight - layout.y1)

    const rel = dist / staffHeight
    let score = 0.15
    if (rel > 1.5) score += 0.35
    else if (rel > 0.7) score += 0.2
    else if (rel < 0.35) score -= 0.35
    else score -= 0.05

    if (layout.coverage < 0.3 && layout.ink < 0.09) score += 0.25
    else if (layout.coverage > 0.65) score -= 0.3
    if (layout.span < 0.4) score += 0.1

    const firstTop = staves[0]?.y0 ?? imageHeight * 0.4
    const lastBot = staves[staves.length - 1]?.y1 ?? imageHeight * 0.6
    const above = layout.y1 <= firstTop
    const below = layout.y0 >= lastBot
    if (above && layout.mid > 0.65 && layout.span < 0.3) score += 0.2
    if (above && layout.left > 0.65 && layout.span < 0.35) score += 0.2
    if (layout.right > 0.65) score += 0.2
    if (below && layout.right > 0.55 && layout.coverage < 0.45) score += 0.15

    return Math.max(0, Math.min(1, score))
}

function fatInkIn(rows: number[], y0: number, y1: number): boolean {
    for (let y = y0; y < y1; y++) {
        if ((rows[y] ?? 0) >= 0.45) return true
    }
    return false
}

function fatInkTowardStaff(layout: BandLayout, staves: Staff[], rows: number[]): boolean {
    let best = Infinity
    let from = 0
    let to = 0
    for (const staff of staves) {
        if (layout.y1 <= staff.y0) {
            const dist = staff.y0 - layout.y1
            if (dist < best) {
                best = dist
                from = layout.y1
                to = staff.y0
            }
        } else if (layout.y0 >= staff.y1) {
            const dist = layout.y0 - staff.y1
            if (dist < best) {
                best = dist
                from = staff.y1 + 1
                to = layout.y0
            }
        }
    }
    return Number.isFinite(best) && fatInkIn(rows, from, to)
}

function trimCredits(
    image: GrayImage,
    band: Band,
    staves: Staff[],
    contents: Band[],
    rows: number[],
    top?: Staff,
    bottom?: Staff,
    prev?: Staff,
    next?: Staff,
): Band {
    const headerUntil = top?.y0 ?? image.height * 0.45
    const footerFrom = bottom?.y1 ?? image.height * 0.55
    const marginTop = prev ? prev.y1 : 0
    const marginBot = next ? next.y0 : image.height

    let y0 = band.y0
    let y1 = band.y1
    const dropped: CreditHit[] = []

    for (const content of contents) {
        const layout = measureBand(image, content, rows)
        const score = creditConfidence(layout, staves, image.height, rows)
        if (score < CREDIT_CROP_MIN) continue

        const inHeader = content.y0 >= marginTop && content.y1 <= headerUntil
        const inFooter = content.y0 >= footerFrom && content.y1 <= marginBot
        if (inHeader) {
            y0 = Math.max(y0, content.y1)
            dropped.push({ y0: content.y0, y1: content.y1, score })
        } else if (inFooter) {
            y1 = Math.min(y1, content.y0)
            dropped.push({ y0: content.y0, y1: content.y1, score })
        }
    }

    // classic booklet: two right-aligned lines under the bass, often fused
    // with lyrics in the same band. walk up from the footer; lyrics keep left ink.
    if (bottom) {
        const hit = findTrailingFooterCredits(
            image,
            bottom.y1,
            y1,
            next ? next.y0 : image.height,
        )
        if (hit) {
            eraseFooterCreditBleed(image, bottom.y1, hit.y0, footerCreditLeft(image, hit.y0, hit.y1))
            y1 = Math.min(y1, hit.y0)
            dropped.push(hit)
        }
    }

    if (y1 - y0 < 12) return { ...band, droppedCredits: dropped }
    return { y0, y1, droppedCredits: dropped }
}

function footerRowKind(image: GrayImage, y: number): 'right' | 'empty' | 'music' {
    if (y < 0 || y >= image.height) return 'empty'
    const split = Math.floor(image.width * FOOTER_SPLIT)
    let left = 0
    let right = 0
    let minX = image.width
    let maxX = 0
    for (let x = 0; x < image.width; x++) {
        if ((image.data[y * image.width + x] ?? 255) >= INK_CROP) continue
        if (x < split) left++
        else right++
        if (x < minX) minX = x
        if (x > maxX) maxX = x
    }
    const leftFrac = left / Math.max(1, split)
    const rightFrac = right / Math.max(1, image.width - split)
    const span = minX < maxX ? (maxX - minX) / image.width : 0
    if (span < 0.08 && leftFrac < 0.04 && rightFrac < 0.04) return 'empty'
    if (leftFrac < FOOTER_LEFT_MAX && rightFrac < FOOTER_RIGHT_MIN) return 'empty'
    if (leftFrac < FOOTER_LEFT_MAX && rightFrac >= FOOTER_RIGHT_MIN) return 'right'
    return 'music'
}

function findTrailingFooterCredits(
    image: GrayImage,
    staffBottom: number,
    cropY1: number,
    limit: number,
): CreditHit | undefined {
    const lo = staffBottom + 1
    const hi = Math.min(cropY1, limit)
    let y = hi
    while (y > lo && footerRowKind(image, y - 1) === 'empty') y--
    const inkBottom = y
    if (inkBottom <= lo) return undefined

    let creditTop = inkBottom
    let lines = 0
    let inLine = false
    while (y > lo) {
        const kind = footerRowKind(image, y - 1)
        if (kind === 'right') {
            if (!inLine) {
                lines++
                inLine = true
            }
            creditTop = y - 1
            y--
            continue
        }
        if (kind === 'empty') {
            inLine = false
            y--
            continue
        }
        break
    }

    const height = inkBottom - creditTop
    if (lines < FOOTER_MIN_LINES || height < FOOTER_MIN_HEIGHT) return undefined
    return {
        y0: creditTop,
        y1: inkBottom,
        score: Math.min(1, 0.55 + lines * 0.15),
    }
}

function footerCreditLeft(image: GrayImage, y0: number, y1: number): number {
    let minX = image.width
    for (let y = y0; y < y1; y++) {
        for (let x = 0; x < minX; x++) {
            if ((image.data[y * image.width + x] ?? 255) < INK_CROP) {
                minX = x
                break
            }
        }
    }
    return minX
}

function rowRightFrac(image: GrayImage, y: number): number {
    const split = Math.floor(image.width * FOOTER_SPLIT)
    let right = 0
    for (let x = split; x < image.width; x++) {
        if ((image.data[y * image.width + x] ?? 255) < INK_CROP) right++
    }
    return right / Math.max(1, image.width - split)
}

function eraseFooterCreditBleed(
    image: GrayImage,
    staffBottom: number,
    creditTop: number,
    creditLeft: number,
) {
    // mixed rows just above the credit block still hold the top of "bobby gray"
    // beside bass lyrics. slurs are too thin on the right to pass `0.05`.
    const cut = Math.max(0, creditLeft - 2)
    for (let y = creditTop - 1; y > staffBottom; y--) {
        const kind = footerRowKind(image, y)
        if (kind === 'empty') continue
        if (kind === 'right') {
            for (let x = 0; x < image.width; x++) image.data[y * image.width + x] = 255
            continue
        }
        if (rowRightFrac(image, y) < 0.05) break
        for (let x = cut; x < image.width; x++) {
            image.data[y * image.width + x] = 255
        }
    }
}

function findSystemBands(image: GrayImage): Band[] {
    const staves = findStaffs(image)
    const rows = rowInk(image, INK_CROP)
    const contents = findContentBands(rows)

    if (staves.length < 2) {
        return [trimCredits(image, { y0: 0, y1: image.height }, staves, contents, rows)]
    }

    // classic tags are grand-staff: pair consecutive staves into systems
    const bands: Band[] = []
    for (let i = 0; i + 1 < staves.length; i += 2) {
        const top = staves[i]
        const bottom = staves[i + 1]
        if (!top || !bottom) continue
        const prev = i >= 1 ? staves[i - 1] : undefined
        const next = staves[i + 2]
        const raw = cropAroundStaves(image, top, bottom, next, prev)
        bands.push(trimCredits(image, raw, staves, contents, rows, top, bottom, prev, next))
    }

    return bands.length ? bands : [trimCredits(image, { y0: 0, y1: image.height }, staves, contents, rows)]
}

function cropAroundStaves(
    image: GrayImage,
    top: Staff,
    bottom: Staff,
    next?: Staff,
    prev?: Staff,
): Band {
    const staffHeight = Math.max(top.y1 - top.y0, 12)
    const stemPad = Math.round(staffHeight * 0.9)
    const rows = rowInk(image, INK_CROP)

    let y0 = Math.max(0, top.y0 - stemPad)
    let y1 = Math.min(image.height, bottom.y1 + stemPad)
    const limit = next ? next.y0 - 4 : image.height
    const ceiling = Math.max(prev ? prev.y1 + 4 : 0, top.y0 - Math.round(staffHeight * 1.85))
    const lyricInk = 0.02

    while (y0 > ceiling) {
        if ((rows[y0 - 1] ?? 0) >= lyricInk) {
            y0--
            continue
        }
        // count the whole empty run we are in, not just the rows above —
        // starting mid-gutter made title/staff gaps look smaller than they are
        let gapStart = y0 - 1
        while (gapStart > ceiling && (rows[gapStart - 1] ?? 0) < lyricInk) gapStart--
        let gapEnd = y0
        while (gapEnd < top.y0 && (rows[gapEnd] ?? 0) < lyricInk) gapEnd++
        if (gapEnd - gapStart >= CONTENT_GAP) break
        y0 = gapStart
    }

    // keep lyrics / stems that sit just below the bass staff, but not the next system
    while (y1 < limit) {
        const row = rows[y1] ?? 0
        if (row >= EMPTY_ROW) {
            y1++
            continue
        }
        let gap = 0
        while (y1 + gap < limit && (rows[y1 + gap] ?? 0) < EMPTY_ROW) gap++
        if (gap >= CONTENT_GAP) break
        y1 += gap
    }

    return { y0, y1 }
}

function extractBand(image: GrayImage, band: Band, x0 = 0, x1 = image.width): GrayImage {
    const width = x1 - x0
    const height = band.y1 - band.y0
    const data = new Uint8Array(width * height)

    for (let y = 0; y < height; y++) {
        const srcY = band.y0 + y
        const srcOff = srcY * image.width + x0
        data.set(image.data.subarray(srcOff, srcOff + width), y * width)
    }

    return { width, height, data }
}

function rotate90cw(image: GrayImage): GrayImage {
    // sharp.rotate() on raw 1-channel buffers scrambles pixels; do it ourselves
    const { width, height, data } = image
    const rotated: GrayImage = {
        width: height,
        height: width,
        data: new Uint8Array(width * height),
    }

    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const nx = height - 1 - y
            const ny = x
            rotated.data[ny * rotated.width + nx] = data[y * width + x] ?? 255
        }
    }

    return rotated
}

async function rotateScaleThreshold(image: GrayImage): Promise<GrayImage> {
    const rotated = rotate90cw(image)
    // libvips scrambles resize of raw 1-channel buffers; round-trip through png
    const png = await sharp(Buffer.from(rotated.data), {
        raw: { width: rotated.width, height: rotated.height, channels: 1 },
    })
        .png()
        .toBuffer()

    const { data, info } = await sharp(png)
        .resize({
            width: CONTENT_WIDTH,
            kernel: sharp.kernel.lanczos3,
        })
        .grayscale()
        .raw()
        .toBuffer({ resolveWithObject: true })

    const gray = { width: info.width, height: info.height, data: new Uint8Array(data) }
    const binary = evenStaffWidth(morphClose(hysteresisThreshold(gray)))
    return padToPrinterWidth(binary)
}

function hysteresisThreshold(image: GrayImage): GrayImage {
    const { width, height, data } = image
    const t = otsu(data)
    const strong = Math.max(1, t - HYSTERESIS_STRONG)
    const weak = Math.min(255, t + HYSTERESIS_WEAK)
    const out = new Uint8Array(data.length).fill(255)
    const stack: number[] = []

    for (let i = 0; i < data.length; i++) {
        if ((data[i] ?? 255) < strong) {
            out[i] = 0
            stack.push(i)
        }
    }

    // 8-connected so slur curves and note-head antialias stay one piece
    while (stack.length > 0) {
        const i = stack.pop() ?? 0
        const x = i % width
        const y = (i / width) | 0
        for (let dy = -1; dy <= 1; dy++) {
            for (let dx = -1; dx <= 1; dx++) {
                if (dx === 0 && dy === 0) continue
                const nx = x + dx
                const ny = y + dy
                if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue
                const ni = ny * width + nx
                if (out[ni] === 0) continue
                if ((data[ni] ?? 255) >= weak) continue
                out[ni] = 0
                stack.push(ni)
            }
        }
    }

    return { width, height, data: out }
}

function morphClose(image: GrayImage): GrayImage {
    // vertical close: after rotation slurs run down the receipt. this mends
    // 1px breaks without filling open note-heads or fattening staffs.
    return erodeVertical(dilateVertical(image))
}

function dilateVertical(image: GrayImage): GrayImage {
    return morphVertical(image, true)
}

function erodeVertical(image: GrayImage): GrayImage {
    return morphVertical(image, false)
}

function morphVertical(image: GrayImage, dilateInk: boolean): GrayImage {
    const { width, height, data } = image
    const out = new Uint8Array(data.length)

    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            let ink = !dilateInk
            for (let dy = -1; dy <= 1; dy++) {
                const ny = y + dy
                if (ny < 0 || ny >= height) {
                    if (!dilateInk) ink = false
                    continue
                }
                const isInk = data[ny * width + x] === 0
                if (dilateInk && isInk) ink = true
                if (!dilateInk && !isInk) ink = false
            }
            out[y * width + x] = ink ? 0 : 255
        }
    }

    return { width, height, data: out }
}

function evenStaffWidth(image: GrayImage): GrayImage {
    // after 90° cw, staff lines are vertical. thin horizontal slices of those
    // lines get rewritten to a uniform `STAFF_LINE_WIDTH`; fat runs (notes,
    // barlines, clefs) are left alone.
    const { width, height, data } = image
    const out = new Uint8Array(data)

    for (let y = 0; y < height; y++) {
        const row = y * width
        let x = 0
        while (x < width) {
            if (out[row + x] !== 0) {
                x++
                continue
            }
            let x1 = x + 1
            while (x1 < width && out[row + x1] === 0) x1++
            const run = x1 - x
            if (run >= 1 && run <= THIN_RUN_MAX) {
                for (let i = x; i < x1; i++) out[row + i] = 255
                const mid = (x + x1) >> 1
                const start = mid - (STAFF_LINE_WIDTH >> 1)
                for (let i = 0; i < STAFF_LINE_WIDTH; i++) {
                    const px = start + i
                    if (px >= 0 && px < width) out[row + px] = 0
                }
            }
            x = x1
        }
    }

    return { width, height, data: out }
}

function padToPrinterWidth(image: GrayImage): GrayImage {
    if (image.width === PRINTER_WIDTH) return image

    const left = Math.max(0, Math.floor((PRINTER_WIDTH - image.width) / 2))
    const data = new Uint8Array(PRINTER_WIDTH * image.height).fill(255)

    for (let y = 0; y < image.height; y++) {
        const src = image.data.subarray(y * image.width, (y + 1) * image.width)
        data.set(src, y * PRINTER_WIDTH + left)
    }

    return { width: PRINTER_WIDTH, height: image.height, data }
}

function otsu(data: Uint8Array): number {
    const hist = new Array<number>(256).fill(0)
    for (const value of data) {
        hist[value] = (hist[value] ?? 0) + 1
    }

    const total = data.length
    let sum = 0
    for (let i = 0; i < 256; i++) sum += i * (hist[i] ?? 0)

    let sumB = 0
    let wB = 0
    let max = 0
    let thresh = 127

    for (let t = 0; t < 256; t++) {
        wB += hist[t] ?? 0
        if (wB === 0) continue
        const wF = total - wB
        if (wF === 0) break
        sumB += t * (hist[t] ?? 0)
        const mB = sumB / wB
        const mF = (sum - sumB) / wF
        const between = wB * wF * (mB - mF) ** 2
        if (between >= max) {
            max = between
            thresh = t
        }
    }

    return thresh
}

function parseTags(xml: string): Tag[] {
    const blocks = xml.match(/<tag[\s\S]*?<\/tag>/g) ?? []
    return blocks.map(block => ({
        id: Number(grab(block, 'id')),
        title: decodeEntities(grab(block, 'Title')),
        arranger: decodeEntities(grab(block, 'Arranger')),
        classic: grab(block, 'Classic'),
        sheetMusic: decodeEntities(grab(block, 'SheetMusic')),
    }))
}

function grab(block: string, name: string): string {
    // `SheetMusic` must not match `SheetMusicAlt`; require an exact tag name
    return block.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`))?.[1]?.trim() ?? ''
}

function decodeEntities(value: string): string {
    return value
        .replaceAll('&amp;', '&')
        .replaceAll('&lt;', '<')
        .replaceAll('&gt;', '>')
        .replaceAll('&quot;', '"')
        .replaceAll('&apos;', "'")
        .replaceAll(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)))
}

function slug(value: string): string {
    return value
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
}

function tagPrefix(tag: Tag): string {
    const n = Number(tag.classic)
    if (Number.isFinite(n) && n > 0) return String(n).padStart(3, '0')
    return String(tag.id)
}

function tagByIdUrl(id: number): string {
    return `https://www.barbershoptags.com/api.php?id=${id}&client=${CLIENT}` +
        `&fldlist=id,Title,Arranger,SheetMusic,Classic`
}

async function fetchText(url: string): Promise<string> {
    const response = await fetch(url, { headers: requestHeaders() })
    if (!response.ok) throw new Error(`${response.status} ${url}`)
    return response.text()
}

async function fetchBuffer(url: string): Promise<Buffer> {
    const response = await fetch(url, { headers: requestHeaders() })
    if (!response.ok) throw new Error(`${response.status} ${url}`)
    return Buffer.from(await response.arrayBuffer())
}

function requestHeaders(): Record<string, string> {
    return { 'user-agent': `${CLIENT}/1.0 (classic tag processor)` }
}

await main()
