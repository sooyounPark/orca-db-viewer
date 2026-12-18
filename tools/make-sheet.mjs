// 워크시트 편집기용 src/sheet.html = src/panel.html + sheet-flag.js (panel.html 만 고치면 된다)
import { readFileSync, writeFileSync } from 'node:fs'
const html = readFileSync('src/panel.html', 'utf8')
const tag = '<script src="./dialect.js"></script>'
if (!html.includes(tag)) throw new Error('panel.html 에서 dialect.js 줄을 찾지 못함')
writeFileSync('src/sheet.html', html.replace(tag, '<script src="./sheet-flag.js"></script>\n  ' + tag))
console.log('src/sheet.html 만듦')
