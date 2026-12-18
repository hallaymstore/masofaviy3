(function(){
document.addEventListener('submit',function(e){
var f=e.target;if(!f.classList.contains('appeal-upload'))return;
e.preventDefault();var file=f.querySelector('input[type=file]').files[0],status=f.querySelector('[role=status]'),btn=f.querySelector('button');
if(!file||file.size>2097152){status.textContent='Rasm 2 MB dan oshmasligi kerak.';return;}
btn.disabled=true;status.textContent='Yuklanmoqda…';
var reader=new FileReader();reader.onerror=function(){btn.disabled=false;status.textContent='Rasmni o‘qib bo‘lmadi.';};
reader.onload=function(){var xhr=new XMLHttpRequest();xhr.open('POST',f.getAttribute('data-endpoint'));xhr.setRequestHeader('Content-Type','application/json');xhr.setRequestHeader('x-csrf-token',f.querySelector('[name=_csrf]').value);xhr.onload=function(){btn.disabled=false;if(xhr.status===201){status.textContent='Yuklandi';location.reload();}else{status.textContent='Yuklash rad etildi ('+xhr.status+').';}};xhr.onerror=function(){btn.disabled=false;status.textContent='Tarmoq xatosi.';};xhr.send(JSON.stringify({data:String(reader.result).split(',')[1]}));};reader.readAsDataURL(file);
});
})();