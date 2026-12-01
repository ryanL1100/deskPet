type Key = [code: number, legend: string, width?: number, name?: string];

export const keyboardRows: Key[][] = [
  [[53, "Esc"], [122, "F1"], [120, "F2"], [99, "F3"], [118, "F4"], [96, "F5"], [97, "F6"], [98, "F7"], [100, "F8"], [101, "F9"], [109, "F10"], [103, "F11"], [111, "F12"]],
  [[50, "`"], [18, "1"], [19, "2"], [20, "3"], [21, "4"], [23, "5"], [22, "6"], [26, "7"], [28, "8"], [25, "9"], [29, "0"], [27, "−"], [24, "="], [51, "⌫", 1.75, "退格"]],
  [[48, "⇥", 1.5, "Tab"], [12, "Q"], [13, "W"], [14, "E"], [15, "R"], [17, "T"], [16, "Y"], [32, "U"], [34, "I"], [31, "O"], [35, "P"], [33, "["], [30, "]"], [42, "＼", 1.25]],
  [[57, "⇪", 1.7, "Caps Lock"], [0, "A"], [1, "S"], [2, "D"], [3, "F"], [5, "G"], [4, "H"], [38, "J"], [40, "K"], [37, "L"], [41, ";"], [39, "'"], [36, "↵", 2.2, "回车"]],
  [[56, "⇧", 2.15, "左 Shift"], [6, "Z"], [7, "X"], [8, "C"], [9, "V"], [11, "B"], [45, "N"], [46, "M"], [43, ","], [47, "."], [44, "/"], [60, "⇧", 2.65, "右 Shift"]],
  [[63, "fn", 1.1], [59, "⌃", 1.1, "左 Control"], [58, "⌥", 1.1, "左 Option"], [55, "⌘", 1.2, "左 Command"], [49, "", 5, "空格"], [54, "⌘", 1.2, "右 Command"], [61, "⌥", 1.1, "右 Option"], [123, "←"], [125, "↓"], [126, "↑"], [124, "→"]],
];

const keyCodes = new Map<string, number>([
  ["Escape", 53], ["Backspace", 51], ["Tab", 48], ["Enter", 36],
  ["CapsLock", 57], ["Space", 49], ["ShiftLeft", 56], ["ShiftRight", 60],
  ["ControlLeft", 59], ["ControlRight", 62], ["AltLeft", 58], ["AltRight", 61],
  ["MetaLeft", 55], ["MetaRight", 54], ["ArrowLeft", 123], ["ArrowRight", 124],
  ["ArrowUp", 126], ["ArrowDown", 125], ["Backquote", 50], ["Minus", 27],
  ["Equal", 24], ["BracketLeft", 33], ["BracketRight", 30], ["Backslash", 42],
  ["Semicolon", 41], ["Quote", 39], ["Comma", 43], ["Period", 47], ["Slash", 44],
]);

for (const [code, legend] of keyboardRows.flat()) {
  if (/^[A-Z]$/.test(legend)) keyCodes.set(`Key${legend}`, code);
  if (/^[0-9]$/.test(legend)) keyCodes.set(`Digit${legend}`, code);
  if (/^F[0-9]+$/.test(legend)) keyCodes.set(legend, code);
}

export function physicalKeyCode(code: string) {
  return keyCodes.get(code);
}
