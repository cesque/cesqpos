import { EscPosUSB } from 'cesqpos/usb'
import { EscPosNetwork } from 'cesqpos/network'

import {
    cut,
    selectJustification,
    bold,
    selectCharacterSize,
    printAndFeedLines,
    text,
    type EscPosPrinter,
} from 'cesqpos'

const LF = 0x0a

const init = [
    0x1b, 0x40, // init
    0x1c, 0x2e, // character mode: single byte,
    0x1b, 0x4d, 0x00, // font A
]

const buffer = Buffer.from([
    ...init,
    selectJustification('centered'),
    selectCharacterSize(2, 2),
    bold(), text('Shopping list'), bold(false), LF,
    selectCharacterSize(1, 1),
    LF,
    text('This is a test file'),
    printAndFeedLines(10),
    cut(),
].flat())

const printer: EscPosPrinter = process.argv.includes('--usb')
    ? new EscPosUSB()
    : new EscPosNetwork()

printer.open()
printer.write(buffer, () => {
    printer.close()
})
