// 遮罩合成的像素運算放在 worker，避免大檔輸出時卡住伺服器 (D-108)。
import { parentPort, workerData } from 'node:worker_threads';
import { applyLocalLayers } from '../public/local-adjust.js';

const { rgb, width, height, layers, blur } = workerData;
const pixels = new Uint8Array(rgb.buffer, rgb.byteOffset, rgb.byteLength);
applyLocalLayers(pixels, width, height, layers, blur);
parentPort.postMessage({ rgb: pixels });
