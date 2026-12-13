export function fmt(date){
  const d=new Date(date+"T12:00:00");
  const opts={weekday:"short",month:"short",day:"numeric"};
  if(d.getFullYear()!==new Date().getFullYear()) opts.year="numeric";
  return d.toLocaleDateString("en-US",opts);
}
// 2h stale threshold matches check_mini_health's own ALERT_THRESHOLD_SECONDS
// (backup-workstation) -- so "stale" here means the same thing it means to
// the actual alert Lambda, not an arbitrary separate UI cutoff.
export function fmtHeartbeatAge(iso){
  if(!iso) return{text:"never",stale:true};
  const diffMs=Date.now()-new Date(iso).getTime();
  const mins=Math.floor(diffMs/60000);
  const stale=diffMs>2*3600*1000;
  let text;
  if(mins<1) text="just now";
  else if(mins<60) text=`${mins}m ago`;
  else if(mins<1440) text=`${Math.floor(mins/60)}h ago`;
  else text=`${Math.floor(mins/1440)}d ago`;
  return{text,stale};
}
export function fmtBytes(bytes){
  if(bytes===null||bytes===undefined) return"—";
  if(bytes<1024) return`${bytes} B`;
  const units=["KB","MB","GB","TB"];
  let val=bytes,i=-1;
  do{val/=1024;i++;}while(val>=1024&&i<units.length-1);
  return`${val.toFixed(val<10?1:0)} ${units[i]}`;
}
export function copyText(t){if(!t)return;navigator.clipboard.writeText(t).catch(()=>{const ta=document.createElement("textarea");ta.value=t;document.body.appendChild(ta);ta.select();document.execCommand("copy");document.body.removeChild(ta);});}
export function uid(){return Math.random().toString(36).slice(2,9);}

export const money=n=>n>=1e6?`$${n/1e6}M`:`$${Math.round(n/1000)}K`;
export const fmtMonthYear=dateStr=>{
  if(!dateStr) return "";
  return new Date(dateStr+"T12:00:00").toLocaleDateString("en-US",{month:"short",year:"numeric"});
};

export const fmtMonShort=monthStr=>{
  const d=new Date(monthStr+"-01T12:00:00");
  return d.toLocaleDateString("en-US",{month:"short"})+" "+String(d.getFullYear()).slice(2);
};

export const MONTHS_SHORT=["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
