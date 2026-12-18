import assert from 'node:assert/strict'

import { text } from './text.js'

const GS = 0x1d
const k = 0x6b

/** Prints a UPC-A Barcode
 * 
 * Modular check character is added automatically.
 * Left guard bar/center bar/right guard bar are added automatically.
 * */
export function printBarcodeUpcA(data: string) {
    assert(data.length == 11)

    const codes = text(data)

    assert(codes.every(charCode => charCode >= 48 && charCode <= 57))
    
    return [GS, k, 65, codes.length, ...codes]
}