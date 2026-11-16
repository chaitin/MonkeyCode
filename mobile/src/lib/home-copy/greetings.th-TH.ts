/**
 * [INPUT]: ขึ้นกับ HomeGreetingPeriod ใน ./types
 * [OUTPUT]: คำทักทายหน้าแรกภาษาไทย ครบทุกช่วงเวลา (ฉบับคัดเลือก)
 * [POS]: คลังข้อความสร้างสรรค์ภาษาไทย
 * [PROTOCOL]: ช่วงเวลาต้องตรงกับ zh-CN (5-11 / 11-14 / 14-18 / 18-23 / 23-5)
 */
import type { HomeGreetingPeriod } from "./types";
const PERIODS = [
  { startHour: 5, endHour: 11 },
  { startHour: 11, endHour: 14 },
  { startHour: 14, endHour: 18 },
  { startHour: 18, endHour: 23 },
  { startHour: 23, endHour: 5 },
];

function build(
  copy: string[][],
): HomeGreetingPeriod[] {
  return PERIODS.map((period, index) => ({
    ...period,
    greetings: [{ headline: copy[index][0], subtitles: copy[index].slice(1) }],
  }));
}

export const greetings: readonly HomeGreetingPeriod[] = build([
  [
    'ยังไม่ตื่นดีใช่ไหม เดี๋ยวเราจะเริ่มให้',
    'บอกทางโทรศัพท์ ให้คอมพิวเตอร์ทำ คุณค่อย ๆ ตื่น',
    'บอกสั้น ๆ ก็พอ ไม่ต้องสมบูรณ์แบบ',
  ],
  [
    'ส่งงานก่อนพักเที่ยง',
    'ส่งจากโทรศัพท์แล้วไปกินข้าวได้เลย',
    'กลับมาแล้วค่อยดูความคืบหน้า',
  ],
  [
    'ช่วงบ่ายต้น ๆ เหมาะกับการเดินหน้า',
    'งานซ้ำ ๆ ให้คอมพิวเตอร์ทำ เหลือการตัดสินใจไว้กับคุณ',
    'บอกงานทางโทรศัพท์ แล้วมันจะทำไปพร้อมกัน',
  ],
  [
    'วันนี้พอเท่านี้',
    'ส่งงานเล็ก ๆ จากโทรศัพท์แล้วเลิกงานได้',
    'ดูความคืบหน้าทางคอมพิวเตอร์ แล้วพักผ่อนแต่หัวค่ำ',
  ],
  [
    'ดึกแล้วไม่ต้องฝืน',
    'ส่งไว้แล้วพรุ่งนี้ค่อยดูผล',
    'คอมพิวเตอร์ทำต่อได้ คุณนอนก่อน',
  ],
]);