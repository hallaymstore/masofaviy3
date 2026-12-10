# Jonli dars ichida LAB va doska

Faol/kutilayotgan xonaning egasiga **LAB** va **Jonli doska** tugmalari chiqadi. Bitta tugma sahnani ochadi va brauzerning ekran ruxsati oynasini chiqaradi. «Shu varaq» tanlanadi. Brauzer ruxsatini ilova avtomatik tasdiqlamaydi. Talabada sahna katta, yoqilgan o‘qituvchi kamerasi o‘ng yuqorida dumaloq ko‘rinadi. **LAB** ↔ **Doska** bir xil chegaralangan video oqimda almashadi. **Darsga qaytish** yoki **Uzatishni to‘xtatish** ekranni darhol to‘xtatadi, kamera/mikrofonga tegmaydi.

Desktop Chromium mos bo‘lmasa, vositani alohida varaqqa ochib, oddiy **Ekran** tugmasida shu varaqni qo‘lda tanlash mumkin. Legacy (Lite) rejimi mavjud kam trafik slayd mexanizmini saqlaydi.

Security invariant: request with a user click; verify current tab using opaque in-memory Capture Handle, exposed only to the same origin; restrict or crop before calling mediasoup produce; stop raw tracks when user cancels, another source is chosen, a crop fails, the dialog closes or signaling disconnects. Screen audio is never requested. Only the capture-surface child, not the room/toolbar/chat, is sent. Existing room camera and microphone use their own producers.

Local checks: unit tests for the exact frame/catalog, Wrong Tab and crop failure; two synthetic authenticated users in a real test mediasoup room with a synthetic approved capture source. Checked video receipt, camera PiP, teacher-only board, switching without another prompt, and stopping. An actual browser still requires the user to confirm the picker.
