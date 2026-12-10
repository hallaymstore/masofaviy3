import { z } from 'zod';

const templates = {
  lessonOutline: {
    label: '45 daqiqalik ma’ruza rejasi',
    prompt: 'Ochiq pedagogik bilim asosida 45 daqiqalik umumiy ma’ruza rejasi namunasini tuz. Kirish, tushuntirish, faol mashq va yakunni daqiqalar bo‘yicha taqsimla. Haqiqiy shaxs va joylardan foydalanma.'
  },
  microeconomics: {
    label: 'Talab va taklif mashqlari',
    prompt: 'Talab va taklif bo‘yicha o‘zbekcha uchta boshlang‘ich mashq tuz. Barcha mahsulot va sonlar to‘qima misol bo‘lsin. Izohli javoblarni oxirida ajrat.'
  },
  optics: {
    label: 'Yung tajribasini tushuntirish',
    prompt: 'Yungning ikki tirqish tajribasini universitetning birinchi bosqichi uchun tushuntir. Asosiy formula, birliklar va bitta to‘qima sonli misolni keltir.'
  },
  studyPlan: {
    label: 'Imtihonga tayyorgarlik rejasi',
    prompt: 'Real talaba ma’lumotlarini ishlatmasdan, imtihonga tayyorgarlik uchun yetti kunlik umumiy reja tuz. Takrorlash, qisqa mashqlar va dam olish vaqtini qo‘sh.'
  },
  scheduleExample: {
    label: 'Dars jadvali uchun bo‘sh namuna',
    prompt: 'Haqiqiy jadvalni tahlil qilma. O‘qituvchi A, Guruh X kabi to‘qima belgilardan foydalanib, dars jadvali uchun kichik shablon va to‘qnashuvlarni tekshirish ro‘yxatini ber. Barcha namunalar to‘qima ekanini yoz.'
  },
  reminderExample: {
    label: 'Eslatma uchun to‘qima namuna',
    prompt: 'Haqiqiy ism, raqam, auditoriya va sana kiritmasdan o‘quv vazifasi eslatmasining qisqa shablonini tuz. Guruh, topshiriq va muddat uchun to‘ldiriladigan bo‘sh joylarni ajrat. Hech qanday xabar yuborilgan deb yozma.'
  }
} as const;

type PublicAssistantTopic = keyof typeof templates;
const topicIds = Object.keys(templates) as PublicAssistantTopic[];
const topicSet = new Set<string>(topicIds);
const staff = new Set([
  'superadmin', 'admin', 'rektor', 'prorektor', 'dekan', 'dekan_orinbosari',
  'kafedra_mudiri', 'tyutor', 'texnik_xodim', 'kutubxonachi', 'oqituvchi'
]);

export const publicAssistantTopics = topicIds.map((id) => ({ id, label: templates[id].label }));

export const publicAssistantBody = z.object({
  topic: z.custom<PublicAssistantTopic>((value) => typeof value === 'string' && topicSet.has(value)),
  confirmAdultPublicUse: z.literal(true)
}).strict();

export function isPublicAssistantStaff(actualRole: string, effectiveRole: string): boolean {
  return staff.has(actualRole) && staff.has(effectiveRole);
}

export function publicAssistantPayload(topic: PublicAssistantTopic) {
  return {
    systemInstruction: { parts: [{ text: 'Siz umumiy ta’lim bo‘yicha yordamchisiz. O‘zbek lotin yozuvida qisqa va sodda tushuntiring. Haqiqiy shaxslar, maxfiy hujjatlar yoki tashkilotga ichki ma’lumotlar haqida taxmin qilmang. Namunaviy ma’lumot to‘qima ekanini bildiring.' }] },
    contents: [{ role: 'user', parts: [{ text: templates[topic].prompt }] }],
    generationConfig: { temperature: 0.25, maxOutputTokens: 1200 }
  };
}
