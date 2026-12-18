import { readFile } from 'node:fs/promises'
import { PNG } from 'pngjs'

import { convertImageToRasterBitImage } from './raster.js'

export async function convertImageFromFileToRasterBitImage(path: string) {
    const file = await readFile(path)
    const png = PNG.sync.read(file)

    /* {
        width: 200,
        height: 133,
        depth: 8,
        interlace: false,
        palette: false,
        color: true,
        alpha: false,
        bpp: 3,
        colorType: 2,
        data: <Buffer 29 48 4d ...>,
    } */

    return convertImageToRasterBitImage(png)
}
