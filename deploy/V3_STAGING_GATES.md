# MASOFAVIY 3: qabul sinovlari

2026-12-10 bazaviy `acf2faa` commit bugungi Work’dagi ovoz, jonli dars va o‘quv modullarini o‘z ichiga oladi. Alohida Chat’dagi deployment hisoboti jonli checkout va serverga xos o‘zgarishlar haqida; GitHub tasdig‘i production deploy tasdig‘i emas.

## Izolyatsiya

- Avval mavjud server checkout, serverga xos fayllar va migratsiya holatini aniqlang. Asosiy checkoutni ustidan yozmang.
- Qabul sinovlari alohida checkout, PostgreSQL nusxasi va alohida fayl omborida o‘tsin. Talaba yozuvlarini demo brauzerlarga yubormang; sinov hisoblari va soxta ma’lumotdan foydalaning.
- Productiondan oldin PostgreSQL, konfiguratsiya va yuklangan fayllar zaxirasini tiklab ko‘ring. Xizmat ishga tushganda migratsiyalar bajariladi; eski kodni qaytarish bazani qaytarmaydi. V2 xizmati va konfiguratsiyasiga tegilmaydi.

## O‘tishi shart bo‘lgan ssenariylar

1. Standart va Lite: talaba → chiqish → admin. Admin bosh sahifasi to‘g‘ri shaxsni ko‘rsatadi; brauzerning Orqaga tugmasi va qayta ochilgan sahifada avvalgi profil qaytmaydi. Bir brauzerdagi parallel oynalarni ham tekshiring.
2. O‘quv davri va imtihon davri mustaqil: joriy, o‘tgan, kelasi va bir vaqtning o‘zida bir nechta mos davr, bog‘lanmagan dars va bo‘sh davr. Eski darslarni avtomatik ravishda joriy semestrga kiritmang.
3. Rollar: rektor OTM kesimidagi ko‘rsatkichlar, dekan o‘z fakulteti kesimi, kafedra mudiri o‘z kafedrasi kesimi, admin amaliy boshqaruv. Tashkilot → fakultet → guruh → fan yo‘lida ruxsatlar har bosqichda tekshiriladi; doirasi tayinlanmagan hisobda global natija chiqmaydi.
4. Alohida mavjud tavakkal: bir talaba, bir fan/jadval va bir kunda onlayn hamda qo‘lda qo‘yilgan davomatni har ikki tartibda tekshiring. Ushbu ikki yozuv joriy modelda to‘qnashishi aniqlangan; bu hal etilgan deb hisoblanmasin.
5. Jonli dars: alohida o‘qituvchi va talaba qurilmalarida past ovoz, aks sado, nutq vaqtida asosiy ekranga chiqish va mobil interfeysni tekshiring. `/health` va `/ready` ishlashi shu sinovlarning o‘rnini bosmaydi.
