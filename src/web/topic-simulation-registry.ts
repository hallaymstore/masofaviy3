export const TOPIC_SIMULATIONS = {
  'market-equilibrium': {
    title: 'Talab va taklif muvozanati',
    field: 'Mikroiqtisodiyot',
    description: 'Talab, taklif va narxni o‘zgartirib, muvozanat hamda taqchillik yoki ortiqchalikni kuzating.',
    chart: '',
    controls: []
  },
  'interference': {
    title: 'Yorug‘lik interferensiyasi',
    field: 'Fizika',
    description: 'Yung tajribasida to‘lqin uzunligi, tirqishlar oralig‘i va ekran masofasi polosalarga qanday ta’sir qilishini sinang.',
    chart: '',
    controls: []
  },
  'keynesian-cross': {
    title: 'Keyns xochi: xarajat va daromad',
    field: 'Makroiqtisodiyot',
    description: 'Avtonom xarajat va iste’molga chegaraviy moyillik o‘zgarsa, modeldagi muvozanat daromadi qanday siljishini kuzating.',
    chart: 'Gorizontal o‘q: milliy daromad Y. Vertikal o‘q: rejalashtirilgan xarajat E. Yashil chiziq E = Y.',
    controls: [{ key: 'spending', label: 'Avtonom xarajat A', min: 10, max: 80, value: 30 },
      { key: 'mpc', label: 'Iste’molga chegaraviy moyillik (%)', min: 20, max: 85, value: 60 },
      { key: 'income', label: 'Sinov daromadi Y', min: 0, max: 400, value: 80 }]
  },
  'sampling-mean': {
    title: 'Tanlama o‘rtachasi: 1 dan 6 gacha',
    field: 'Statistika va ehtimollik',
    description: 'Bir xil tasodifiy jarayondan kichik va katta tanlamalarni oling. Tanlama o‘rtachasini nazariy 3,5 bilan taqqoslang.',
    chart: 'Gorizontal o‘q: qiymatlar 1–6. Vertikal o‘q: tanlamadagi foiz. Yashil chiziq nazariy 1/6 ulushi.',
    controls: [{ key: 'sample', label: 'Tanlama hajmi', min: 10, max: 1000, value: 100 }]
  }
} as const;
export type TopicSimulationKey = keyof typeof TOPIC_SIMULATIONS;

export function topicSimulationKey(value: unknown): TopicSimulationKey | null {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(TOPIC_SIMULATIONS, value)
    ? value as TopicSimulationKey : null;
}

export function recommendTopicSimulation(value: string): TopicSimulationKey | null {
  const text = value.normalize('NFKC').toLowerCase().replace(/[‘’ʻʼ`]/g, "'");
  if (/(?:talab.{0,25}taklif|bozor.{0,15}muvozanat|demand.{0,12}supply)/u.test(text)) return 'market-equilibrium';
  if (/(?:keyns.{0,25}xoch|keynes.{0,18}cross|rejalashtirilgan xarajat|xarajatlar multiplikatori)/u.test(text)) return 'keynesian-cross';
  if (/(?:interferensiya|yung.{0,10}tajriba|interference)/u.test(text)) return 'interference';
  if (/(?:tanlama|ehtimol|tanlanma|statistik kuzatuv|sampling mean)/u.test(text)) return 'sampling-mean';
  return null;
}
