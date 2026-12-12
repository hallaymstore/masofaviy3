# Masofaviy3: 3 yadroda parallel darslarni sinash

- 1000 talaba va 200 o‘qituvchi — foydalanuvchilar soni, avtomatik ravishda 1200 bir vaqtdagi media ulanishi emas.
- Bitta dars sahifasi ostida alohida guruh xonalari bo‘lishi mumkin. Klient faqat o‘z xonasining media oqimlariga obuna bo‘ladi. Bir xil media oqimini bir xil odamlar uchun bir necha xonaga nusxalash tarmoq yukini pasaytirmaydi.
- O‘qituvchi odatda audio va kerak bo‘lsa bitta video/ekran oqimini beradi. Talaba avval tomoshabin, mikrofon navbat bilan. Past sifat yoki audio rejimi majburiy sinovga kiradi.
- V3 bitta mediasoup worker’da bir necha router (xona) ochadi. Worker bitta CPU yadrosida ishlaydi. Raqamlar yetarli bo‘lmasa, xuddi shu serverda ikkinchi worker jarayonini alohida staging sinovidan keyin ko‘rib chiqish mumkin. Uchinchi yadroni web/DB va boshqa safdagi saytlar uchun hisobga oling; jarayonlar uchun haqiqiy CPU ulushini faqat o‘lchash yoki resurs cheklovi kafolatlaydi.
- Repo standartida `SFU_MAX_ACTIVE_ROOMS=30`, `SFU_WORKERS=1`, `SFU_EGRESS_BUDGET_MBPS=450` bor. Jonli muhitdagi qiymatlar alohida tekshiriladi. Limitni ko‘tarish quvvatni oshirmaydi. Xonalar bir vaqtda ochilganda worker tanlovi va xona rezervi ham sinov qilinadi.
- Egress taxmini: 500 talaba × 0.6 Mbit/s ≈ 300 Mbit/s, 1000 × 0.6 ≈ 600 Mbit/s. TLS/UDP overhead, zaxira, ikkinchi video va TURN marshrutidagi yuk bu sonlarga kiritilmagan. 50 xona borligi tarmoq formulasini o‘zi o‘zgartirmaydi.

## Izolyatsiyalangan tekshiruv

O‘rnatilgan loyiha ildizidan: `node scripts/sfu-parallel-loopback.mjs 20 1 50`. Argumentlar: sekund, worker soni, xona soni. To‘liq profil: 10×2, 10×5, 25×10, 2×32, 2×33, 1×50 = 50 xona, 500 tomoshabin, 50 ta audio va 50 ta video oqimi. Trafik faqat 127.0.0.1. Skript mediasoup fanout, CPU va mahalliy paket qabulini o‘lchaydi; brauzer DTLS/SRTP, audio dekod, HEMIS login, TURN va haqiqiy Wi-Fi yuki o‘lchanmaydi.

## Jonli muhitga tayyor deb hisoblashdan oldin

Izolyatsiyalangan staging’da, o‘xshash uch yadroli muhitda: 50 xonada 500 tomoshabin + faol o‘qituvchilar, haqiqiy WebRTC orqali 80 daqiqa; smena almashuvini, TURN orqali ulanishni va saytlar/DB o‘sha paytda odatdagi yukda bo‘lishini taqlid qiling. SFU worker yadro ulushi, chiqish trafik, server saytlarining javob vaqti, paket yo‘qolishi va qayta ulanishni qayd qiling. Bitta worker sayt javobini yoki media sifatini yomonlashtirsa, bir vaqtdagi xonalarni jadval orqali bo‘lish, video bitreytini pasaytirish yoki ikkinchi worker’ni sinash kerak. Ikki worker ham yetmasa, media serverini ajratish kerak. Ishlab turgan darslarda yuk testi o‘tkazilmaydi.
