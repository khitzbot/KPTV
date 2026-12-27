const field = document.querySelector('#portal');
const end = document.querySelector('#end');
end.textContent=new Date(end.dateTime).toLocaleString(undefined,{dateStyle:'long',timeStyle:'short'});
document.querySelector('#copy').addEventListener('click',async()=>{
  const note = document.querySelector('#notice');
  try {await navigator.clipboard.writeText(field.value);note.textContent='Copied. Paste the address in your demo portal profile.';}
  catch {field.focus();field.select();field.setSelectionRange(0,field.value.length);note.textContent='Select Copy from the text menu.';}
});
