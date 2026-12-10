/** Local SVG adaptations inspired by 3ducation (see docs/edu-labs-NOTICE.md). */
export const EDU_LAB_ENTRIES = [
  { id: 'edu-pythagoras', title: 'Pifagor teoremasi: uchta kvadrat', subject: 'geometriya',
    description: 'To‘g‘ri burchakli uchburchak katetlarini o‘zgartirib, uch tomondagi kvadrat yuzalarini taqqoslang.',
    search: 'matematika katet gipotenuza kvadrat yuza pifagor pythagoras',
    steps: ['3 va 4 birlikli katetlardan boshlang.', 'Gipotenuza bo‘yicha kvadrat yuzini ikki kichik kvadrat yuzi bilan taqqoslang.', '5 va 12 birlikda tajribani takrorlang.'], pilot: false },
  { id: 'edu-similar-triangles', title: 'O‘xshash uchburchaklar va masshtab', subject: 'geometriya',
    description: 'Masshtab o‘zgarganda tomonlar va yuzalar qanday o‘zgarishini ikkita shakl bilan tekshiring.',
    search: 'matematika geometriya oxshash uchburchak masshtab tomon perimetr yuza',
    steps: ['k = 1 da ikki shaklni solishtiring.', 'k = 2 da tomon va yuza nisbatlarini yozing.', 'Masshtabni 0,5 ga tushiring va o‘zgarishni izohlang.'], pilot: false },
  { id: 'edu-fraction-wall', title: 'Kasrlar devori', subject: 'matematika',
    description: 'Bir xil butunni bo‘laklarga ajratib, kasrlarni ko‘z bilan va son orqali taqqoslang.',
    search: 'matematika kasr surat maxraj teng kasr half fraction',
    steps: ['1/2 va 2/4 ni solishtiring.', 'Maxrajni o‘zgartirib, bir bo‘lak qanchalik kichrayishini kuzating.', '2/3 va 3/5 dan kattasini aniqlang.'], pilot: false },
  { id: 'edu-line-grapher', title: 'Chiziqli grafik: y = mx + b', subject: 'matematika',
    description: 'Qiyalik va boshlang‘ich qiymatni o‘zgartirib, koordinata tekisligida chiziqni kuzating.',
    search: 'matematika algebra chiziqli grafik qiyalik funksiya koordinata',
    steps: ['Avval m = 1 va b = 0 ni sinang.', 'b ni o‘zgartirib, y o‘qi bilan kesishishni kuzating.', 'm ni manfiy tanlang va chiziq yo‘nalishini tushuntiring.'], pilot: false },
  { id: 'edu-water-cycle', title: 'Suv aylanishi', subject: 'yer-fanlari',
    description: 'Suvning bug‘lanish, kondensatsiya, yog‘in va oqim bosqichlarini ketma-ket o‘rganing.',
    search: 'geografiya yer tabiat suv aylanish buglanish kondensatsiya yogin oqim earth water cycle',
    steps: ['Suv havzasidan atmosfera tomon yo‘lni kuzating.', 'Bulut hosil bo‘lishi bilan yog‘inni farqlang.', 'Yer usti oqimi suvni qayerga olib borishini tushuntiring.'], pilot: false },
  { id: 'edu-moon-phases', title: 'Oy fazalari', subject: 'astronomiya',
    description: 'Oyning orbitadagi holatini o‘zgartirib, Yerdan qancha yoritilgan qismi ko‘rinishini kuzating.',
    search: 'astronomiya kosmos oy faza quyosh yer yangi oy tolin moon',
    steps: ['Orbita holatini 0° ga o‘rnating.', '90°, 180° va 270° dagi ko‘rinishlarni solishtiring.', 'Fazalar nima uchun Yer soyasi bilan bog‘liq emasligini izohlang.'], pilot: false },
  { id: 'edu-seasons', title: 'Fasllar va Yer o‘qining qiyaligi', subject: 'astronomiya',
    description: 'Yil fasli va geografik kenglik bo‘yicha kunduz davomiyligi qanday o‘zgarishini tekshiring.',
    search: 'astronomiya geografiya yer fasllar o‘q qiyalik tengkunlik kunduz solstice latitude',
    steps: ['40° shimoliy kenglikda iyun va dekabrni taqqoslang.', 'Janubiy yarimsharda natijalar qanday almashishini kuzating.', 'Ekvator bilan yuqori kenglikni solishtiring.'], pilot: false },
] as const;

export type EduLabId = typeof EDU_LAB_ENTRIES[number]['id'];
export const EDU_LAB_IDS = new Set<string>(EDU_LAB_ENTRIES.map(lab => lab.id));
