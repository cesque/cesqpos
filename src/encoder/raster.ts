export interface RgbaImage {
    width: number
    height: number
    data: ArrayLike<number>
}

export function convertImageToRasterBitImage(png: RgbaImage) {
    const data = []

    for (let y = 0; y < png.height; y++) {
        const row = []
        for (let x = 0; x < png.width; x++) {
            const i = (y * png.width + x) * 4

            const r = png.data[i]
            const g = png.data[i + 1]
            const b = png.data[i + 2]
            const a = png.data[i + 3]

            const value = r ?? 0

            row.push(value == 0 ? 1 : 0)
        }

        data.push(row)
    }

    return data
}
