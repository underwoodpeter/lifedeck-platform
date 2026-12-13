import { travelerName } from "./travel";
import { refreshSingleUrl } from "../api";

// ─── PDF UTILITIES ────────────────────────────────────────────────────────────
export async function loadJsPDF() {
  if(window.jspdf) return window.jspdf.jsPDF;
  await new Promise((res,rej)=>{
    const s=document.createElement("script");
    s.src="https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js";
    s.onload=res; s.onerror=rej;
    document.head.appendChild(s);
  });
  return window.jspdf.jsPDF;
}

export async function urlToBase64(url) {
  if(!url) return null;
  try {
    const res = await fetch(url);
    if(!res.ok) return null;
    const blob = await res.blob();
    return new Promise(resolve=>{
      const r=new FileReader();
      r.onload=()=>resolve(r.result);
      r.onerror=()=>resolve(null);
      r.readAsDataURL(blob);
    });
  } catch { return null; }
}

export function pdfHeader(doc, title, subtitle) {
  doc.setFillColor(26,58,92);
  doc.rect(0,0,210,22,"F");
  doc.setTextColor(255,255,255);
  doc.setFontSize(16); doc.setFont("helvetica","bold");
  doc.text("LIFEDECK",10,10);
  doc.setFontSize(9); doc.setFont("helvetica","normal");
  doc.text(title,10,16);
  if(subtitle) { doc.setFontSize(8); doc.text(subtitle,210-10,16,{align:"right"}); }
  doc.setTextColor(15,39,68);
  return 28;
}

export function pdfLine(doc, y) {
  doc.setDrawColor(200,215,230); doc.setLineWidth(0.3);
  doc.line(10,y,200,y);
  return y+3;
}

export function pdfLabel(doc, label, value, y, labelW=45) {
  if(!value) return y;
  doc.setFontSize(8); doc.setFont("helvetica","normal");
  doc.setTextColor(100,130,160); doc.text(label,10,y);
  doc.setTextColor(15,39,68); doc.setFont("helvetica","bold");
  const lines=doc.splitTextToSize(String(value),200-10-labelW);
  doc.text(lines,10+labelW,y);
  return y + lines.length*5;
}

export async function addImageToPdf(doc, imageUrl, s3Key, y, maxH=60) {
  // Refresh URL if we have the key
  let url = imageUrl;
  if(s3Key && (!url || url.includes("Expires="))) {
    url = await refreshSingleUrl(s3Key) || url;
  }
  if(!url) return y;
  const b64 = await urlToBase64(url);
  if(!b64) return y;
  const ext = b64.startsWith("data:image/png")?"PNG":"JPEG";
  // Fit image within page width maintaining aspect ratio
  const img = new Image();
  img.src = b64;
  await new Promise(r=>{ img.onload=r; img.onerror=r; });
  const iw=img.naturalWidth||300, ih=img.naturalHeight||200;
  const maxW=180, scale=Math.min(maxW/iw, maxH/ih, 1);
  const w=iw*scale, h=ih*scale;
  if(y+h>280) { doc.addPage(); y=20; }
  doc.addImage(b64,ext,10,y,w,h);
  return y+h+4;
}

// ── Trip Summary PDF ──────────────────────────────────────────────────────────
export async function exportTripPDF(events, travelers, dateFrom, dateTo) {
  const JsPDF = await loadJsPDF();
  const doc = new JsPDF({unit:"mm",format:"a4"});
  const names = travelers.map(t=>t.name).join(" / ");
  const range = `${dateFrom} to ${dateTo}`;
  let y = pdfHeader(doc, "Travel Summary", names);

  doc.setFontSize(9); doc.setFont("helvetica","normal");
  doc.setTextColor(100,130,160);
  doc.text(`Generated ${new Date().toLocaleDateString()} | ${range}`,10,y); y+=8;

  const filtered = events
    .filter(e => e.date && e.date >= dateFrom && e.date <= dateTo)
    .sort((a,b) => a.date.localeCompare(b.date));

  const TYPE_LABEL = {flight:"FLIGHT",hotel:"HOTEL",short_term_rental:"RENTAL",car_rental:"CAR RENTAL",train:"TRAIN",ferry:"FERRY",cruise:"CRUISE",bus:"BUS",call:"CALL/APPT",movie:"MOVIE",hike:"HIKE",document:"DOCUMENT",policy:"POLICY",port_call:"PORT"};

  let lastDate = "";
  for(const e of filtered) {
    if(y > 270) { doc.addPage(); y=20; }

    if(e.date !== lastDate) {
      if(lastDate) y+=2;
      y = pdfLine(doc,y);
      doc.setFontSize(11); doc.setFont("helvetica","bold");
      doc.setTextColor(26,95,180);
      const d=new Date(e.date+"T12:00:00");
      doc.text(d.toLocaleDateString("en-US",{weekday:"long",month:"long",day:"numeric",year:"numeric"}),10,y);
      y+=7; lastDate=e.date;
    }

    // Event type badge
    doc.setFontSize(7); doc.setFont("helvetica","bold");
    doc.setFillColor(240,246,252); doc.setTextColor(26,95,180);
    const typeLabel = TYPE_LABEL[e.type]||e.type.toUpperCase();
    doc.roundedRect(10,y-3,typeLabel.length*2+8,5,1,1,"F");
    doc.text(typeLabel,14,y); y+=6;

    // Event title
    const label = {
      flight:`${e.fromCity||"?"} to ${e.toCity||"?"}${e.layoverCity?` via ${e.layoverCity}`:""}`,
      hotel:e.venueName||"Hotel",
      car_rental:`Car Rental - ${e.agency||""}`,
      train:`Train - ${e.fromCity||"?"} to ${e.toCity||"?"}`,
      ferry:`Ferry - ${e.fromCity||"?"} to ${e.toCity||"?"}`,
      cruise:`Cruise - ${e.ship||e.cruiseLine||""}`,
      bus:`Bus - ${e.fromCity||"?"} to ${e.toCity||"?"}`,
      call:`${e.category||"Call"} - ${e.withWhom||""}`,
      movie:`${e.movieTitle||"Movie"} - ${e.venueName||""}`,
      hike:e.venueName||"Hike",
      document:`${e.docType||"Document"} - ${e.venueName||""}`,
      policy:`${e.policyCategory||"Policy"} - ${e.provider||""}`
    }[e.type]||e.venueName||e.type;

    doc.setFontSize(11); doc.setFont("helvetica","bold"); doc.setTextColor(15,39,68);
    doc.text(label,10,y); y+=5;

    // Details
    doc.setFontSize(8); doc.setFont("helvetica","normal"); doc.setTextColor(74,96,128);
    const details=[];
    if(e.flightNumber) details.push(`Flight: ${e.flightNumber}`);
    if(e.confirmation) details.push(`Conf: ${e.confirmation}`);
    if(e.departureTime) details.push(`Dep: ${e.departureTime}`);
    if(e.arrivalTime) details.push(`Arr: ${e.arrivalTime}`);
    if(e.checkInTime) details.push(`Check-in: ${e.checkInTime}`);
    if(e.checkOutDate) details.push(`Check-out: ${e.checkOutDate}`);
    if(e.boardingTime) details.push(`Boarding: ${e.boardingTime}`);
    if(e.portDepartureTime) details.push(`Departs: ${e.portDepartureTime}`);
    if(e.returnDate) details.push(`Returns: ${e.returnDate}`);
    if(e.distance) details.push(e.distance);
    if(e.elevationGain) details.push(`Gain: ${e.elevationGain}`);
    if(e.difficulty) details.push(e.difficulty);
    if(e.venueAddress) details.push(e.venueAddress);
    if(e.callTime) details.push(e.callTime);
    if(e.provider) details.push(e.provider);
    if(e.cost) details.push(e.cost);
    if(details.length) { doc.text(details.join("  |  "),10,y); y+=5; }
    if(e.notes) { const nl=doc.splitTextToSize(e.notes,185); doc.text(nl,10,y); y+=nl.length*4+1; }

    for(const img of (e.images||[])) {
      if(y>260){doc.addPage();y=20;}
      if(img.label){doc.setFontSize(7);doc.setTextColor(100,130,160);doc.text(img.label,10,y);y+=4;}
      y = await addImageToPdf(doc, img.downloadUrl, img.s3Key, y, 50);
    }
    y+=4;
  }

  doc.save(`lifedeck-trip-${dateFrom}-${dateTo}.pdf`);
}

// ── Document Wallet PDF ───────────────────────────────────────────────────────
export async function exportDocWalletPDF(travelers, events) {
  const JsPDF = await loadJsPDF();
  const doc = new JsPDF({unit:"mm",format:"a4"});
  let y = pdfHeader(doc,"Document Wallet",`Generated ${new Date().toLocaleDateString()}`);

  // Traveler documents (passports)
  for(const t of travelers) {
    if(y>250){doc.addPage();y=20;}
    doc.setFontSize(13); doc.setFont("helvetica","bold"); doc.setTextColor(26,58,92);
    doc.text(t.name,10,y); y+=7;
    y=pdfLine(doc,y);

    for(const pp of (t.passports||[])) {
      if(y>250){doc.addPage();y=20;}
      doc.setFontSize(10); doc.setFont("helvetica","bold"); doc.setTextColor(15,39,68);
      doc.text(`${pp.country} Passport`,10,y); y+=5;
      y=pdfLabel(doc,"Number",pp.number,y);
      y=pdfLabel(doc,"Expires",pp.expiry,y);
      if(pp.imageUrl||pp.imageKey) {
        y=await addImageToPdf(doc,pp.imageUrl,pp.imageKey,y,70);
      }
      y+=4;
    }
    y+=4;
  }

  // Document events (visas, licenses, insurance, etc.)
  const docEvents = events
    .filter(e=>e.type==="document"||e.type==="policy")
    .sort((a,b)=>(a.date||"").localeCompare(b.date||""));

  if(docEvents.length) {
    if(y>250){doc.addPage();y=20;}
    doc.setFontSize(13); doc.setFont("helvetica","bold"); doc.setTextColor(26,58,92);
    doc.text("Documents & Policies",10,y); y+=7;
    y=pdfLine(doc,y);

    for(const e of docEvents) {
      if(y>250){doc.addPage();y=20;}
      const title = e.type==="document"
        ? `${e.docType||"Document"} · ${e.venueName||travelerName(travelers,e.travelerId)||""}`
        : `${e.policyCategory||"Policy"} · ${e.provider||""}`;
      doc.setFontSize(10); doc.setFont("helvetica","bold"); doc.setTextColor(15,39,68);
      doc.text(title,10,y); y+=5;
      y=pdfLabel(doc,"Reference",e.confirmation,y);
      y=pdfLabel(doc,"Issued by",e.issuedBy,y);
      y=pdfLabel(doc,"Purchased",e.purchaseDate||"",y);
      y=pdfLabel(doc,"Effective",e.date,y);
      y=pdfLabel(doc,"Expires",e.checkOutDate||e.coverageEnd,y);
      y=pdfLabel(doc,"Cost",e.cost,y);
      y=pdfLabel(doc,"Notes",e.notes,y);
      for(const img of (e.images||[])) {
        if(y>250){doc.addPage();y=20;}
        y=await addImageToPdf(doc,img.downloadUrl,img.s3Key,y,70);
      }
      y+=5;
    }
  }

  doc.save("lifedeck-documents.pdf");
}
