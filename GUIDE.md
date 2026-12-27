# Asaan Guide: ye project kya hai aur kaise chalana hai

Ye guide us shakhs ke liye hai jisay scheduler ka kuch nahi pata. Upar se neeche parhein.

## 1. Kahani 2 minute mein

Computer mein CPU cores thore hote hain (maslan 4) aur programs bohat zyada. **Scheduler** Linux ka wo hissa hai jo har lamha faisla karta hai ke agla program kaunsa chalega aur kis core par.

Programs do tarah ke hote hain:

| Qisam | Misaal | Kya chahiye |
|---|---|---|
| **Interactive** (fori) | mouse click, video call, web server | CPU bohat thora, lekin **foran** |
| **Batch** (bhari) | video convert, code compile | CPU bohat zyada, thori der se bhi chalega |

**Masla:** jab bhari kaam saare cores ghair lein, to chota fori kaam line mein phans jata hai. Isi ko hum *lag* kehte hain.

**Hamara project:** Linux ke andar apna scheduler lagana jo fori kaam ko pehchan kar jaldi CPU de, aur bhari kaam ko bhi bhooka na mare.

**Ye mumkin kaise hai?** Linux 6.12 se `sched_ext` naam ka plugin system aaya hai. Hum apna scheduler C mein likhte hain, wo **eBPF** ban kar chalte hue Linux mein lag jata hai. Na kernel dobara compile, na restart. Hamara code kharab ho to Linux usay khud nikaal kar apna scheduler (**EEVDF**) wapas laga deta hai.

## 2. Zaroori alfaaz

| Lafz | Asaan matlab |
|---|---|
| **EEVDF** | Linux ka apna default scheduler. Hamara muqabla isi se hai. |
| **Latency** | Program ko CPU milne mein kitni der lagi. |
| **P50 / P99** | 100 dafa napein: P50 = aam der, P99 = sab se buri 1% der. Lag P99 mein nazar aata hai. |
| **µs, ms** | 1 ms = 1000 µs. 1 second = 1000 ms. |
| **DSQ** | Queue, yani wo line jahan tasks CPU ka intezar karte hain. |
| **Slice** | Aik baari mein kitni der CPU milega. |
| **Preemption** | Chalte hue bhari kaam ko rok kar fori kaam ko CPU dena. |
| **Deadline** | Line mein jagah ka number. Chota number = pehle baari. |
| **Starvation** | Kisi task ko CPU milna hi nahi. Ye buri cheez hai. |
| **Watchdog** | Kernel ka chowkidar: koi task had se zyada intezar kare to hamara scheduler nikaal deta hai. |
| **Verifier** | Kernel ka guard: load karne se pehle hamare code ki safety check karta hai. |

## 3. Files

| File | Kaam |
|---|---|
| `src/sched_adaptive.bpf.c` | **Asli scheduler.** Kernel ke andar chalta hai. |
| `src/sched_ctl.c` | Remote control: scheduler on/off, live numbers, auto-tuning. |
| `src/sched_adaptive.h` | Dono ke darmiyan mushtarka cheezein. |
| `bench/latmon.c` | Lag napne wala tool. Har scheduler par aik jaisa chalta hai. |
| `scripts/setup.sh` | VM mein sab kuch install aur build karta hai. |
| `start-ui.cmd` | **Presentation yahan se.** Double-click karein, page khul jata hai. |
| `ui/` | Presentation page ka code, aur recording. |
| `scripts/demo.sh` | Wahi demo sirf terminal mein, bina page ke. |
| `scripts/run_bench.sh` | Poori measurement, nateeja CSV file mein. |
| `scripts/report.py` | CSV se table aur graph. |
| `tests/run_tests.sh` | Check karta hai ke scheduler safe aur sahi hai. |
| `include/scx/` | Linux ki apni official helper files. Hum ne nahi likhi. |
| `testvm/` | Docker image ki recipe: Ubuntu, Linux 7.0 aur QEMU. |
| `docs/REPORT.md` | Lab report (English). |

## 4. Teen versions, aik kahani

Viva mein yehi kahani sunani hai. Har version pichle ka masla hal karta hai.

**V1 `naive`:** do lines, VIP aur Batch. VIP hamesha pehle.
Masle: jo batch task chal raha hai wo 20 ms tak nahi hatta, to VIP phir bhi intezar karta hai. Aur agar VIP bohat hon to batch kabhi nahi chalta (starvation), phir watchdog scheduler nikaal deta hai.

**V2 `llc`:** aik line per L3 cache, aur har task ko **deadline** number. Fori task ko chota number milta hai. Intezar karne wale ka number wahin rehta hai jabke baqi sab aage barhte jate hain, is liye sab ki baari aati hai. Starvation khatam.
Masla: chalte hue task ko ab bhi koi nahi rokta.

**V3 `adaptive`:** V2 + **preemption**. Fori task aaye to sab se kam zaroori batch task ko rok dete hain. Do guard hain taake har waqt rokna na shuru ho jaye:
1. Batch task ko kam se kam itni der zaroor milegi ("guard" time).
2. Naya task waqai kaafi zyada zaroori ho.

*Adaptive* is liye ke `sched_ctl` har second P99 dekh kar guard khud badalta hai: lag zyada to guard chota, lag kam to guard bara. P-core/E-core wale CPU par fori tasks pehle P-core par jate hain.

**Scheduler ko kaise pata ke task fori hai?** Do shartein: aik dafa mein 2 ms se kam CPU leta ho, **aur** kul CPU ka 50% se kam istemal karta ho. Doosri shart un bhari kaamon ko pakarti hai jo disk ke liye bar bar rukte hain.

## 5. Apni VirtualBox Ubuntu mein chalana (optional)

**Presentation ke liye ye zaroori nahi, seedha section 6 par jayein.** Hamare laptop par VirtualBox poore load mein kai second ke liye jam jata hai, is liye demo aur measurement Docker mein hain. Ye section tab kaam ka hai jab aap khud Ubuntu mein commands chala kar seekhna chahein.

VM ka naam `TheGreatness` hai. Uska kernel (7.0) theek hai.

**Step 1. Folder VM ko dikhana (ho chuka hai).** Shared folder `osproject` VM mein add hai, aur us se pehle ki halat snapshot `before-osproject` mein mehfooz hai. Kuch bigar jaye to: VM band karein > VirtualBox mein Snapshots > `before-osproject` > Restore. Dhyan rahe, Restore ke baad VM mein snapshot ke baad ka sara kaam chala jata hai.

Kisi doosre computer par khud karna ho to: VM Settings > Shared Folders > plus, Folder Path mein project ka folder aur Folder Name `osproject`.

**Step 2. VM start karein,** Terminal kholein (`Ctrl+Alt+T`), aur project copy karein:

```bash
sudo mkdir -p /mnt/osproject
sudo mount -t vboxsf osproject /mnt/osproject
cp -r /mnt/osproject ~/osproject
cd ~/osproject
```

**Step 3. Install aur build** (sirf pehli dafa, internet chahiye):

```bash
bash scripts/setup.sh
```

**Step 4. Scheduler on karein:**

```bash
sudo ./build/sched_ctl
```

Live numbers aane lagenge. `Ctrl+C` dabayein to Linux wapas EEVDF par. Doosra version: `sudo ./build/sched_ctl -m naive` (ya `llc`, `fifo`).

**Step 5. Safety tests** (taqreeban 1.5 minute). Aakhir mein `0 failed` aana chahiye:

```bash
sudo bash tests/run_tests.sh
```

**Step 6. Measurement** (taqreeban 9 minute). Is dauran VM ko na chherein, aur Windows par Docker, Chrome waghera band kar dein:

```bash
sudo bash scripts/run_bench.sh
python3 scripts/report.py results/bench_*.csv
```

Aap ke paas aik se zyada CSV hon to `*` ki jagah poora naam likhein. Table `.md` mein aur graph `.png` mein milega.

## 6. Presentation

### Kholna

1. VirtualBox band karein. Docker Desktop kholein aur intezar karein ke wo ready ho jaye.
2. Project folder mein `start-ui.cmd` par double-click karein. Browser mein page khulta hai, 10 second baad Linux 7.0 andar chal chuka hota hai.
3. Projector par text chota lage to browser mein `Ctrl` aur `+` dabayein.
4. Kaali window band na karein. Aakhir mein us mein koi key dabayein, sab band ho jata hai.

**Docker na chale to?** Wahi `start-ui.cmd` page ko recording ke sath khol deta hai. Saare buttons phir bhi chalte hain, lekin upar `Recorded` aur tareekh likhi hoti hai. Live ke dauran kuch atak jaye to upar right mein `Recording` dabayein. Recording ko live na kahein: numbers asli hain, magar us din ke.

### Kya dikhana hai (taqreeban 7 minute)

**1. How it works (1.5 min).** V1 select karein aur `Next step` se chalein, phir V3 par step 5 dikhayein.
> "U aik chota fori program hai. V1 mein wo line mein sab se aage hai, phir bhi 20 ms tak intezar karta hai. V3 bhari kaam ko rok deta hai."

**2. Live (3 min).** Is tarteeb se:

| Dabayein | Kya nazar aata hai | Kya bolein |
|---|---|---|
| Kuch nahi | EEVDF neela, "in charge" | "Abhi Linux ka apna scheduler chal raha hai. Slot khali hai." |
| **V1** | Card verifier se guzar kar kernel ke slot mein jata hai. Tasveer mein lambi orange lines | "Kernel ne hamara code check kiya aur laga liya, bina restart. Orange matlab fori program intezar mein hai." |
| **Flood with urgent work** | CPU ki tasveer poori neeli, 5 se 10 second baad card khud bahar | "Bhari kaam ko CPU mila hi nahi. Kernel ke chowkidar ne V1 ko nikaal diya. Computer phir bhi chal raha hai." |
| **V3** | Orange taqreeban ghayab, P99 neeche, guard khud badalta hai | "V3 bhari kaam ko rokta hai aur apne aap ko tune karta hai." |
| **Flood** dobara | V3 nikala nahi jata, grey lines bhi nazar aati hain | "Deadline ki wajah se sab ki baari aati hai." |
| **Crash it** | sched_ctl laal, EEVDF wapas | "Hamara program mar gaya, Linux nahi." |

Neeche wali console mein asli commands aur kernel ke apne messages hain. Koi pooche ke animation to nahi, to yahi dikhayein.

**3. Inside Docker (1.5 min).** Layers par bahar se andar click karein. Asal baat: "Docker's own Linux" par kernel 6.6 likha hai aur "Ubuntu's Linux kernel" par 7.0. Yani container ke andar aik poora alag computer chal raha hai.

**4. Results (1 min).** Paanch dafa ka benchmark. "What we do not claim" khud parh kar sunayein, imandari ke numbers milte hain.

Presentation se pehle do dafa practice karein. Live numbers har dafa thore alag aate hain, ye normal hai.

## 7. Viva ke sawal aur jawab

**Ye simulator hai?**
Nahi. Asli Linux kernel ke andar chalta hai aur system ke tamam normal tasks isi se schedule hote hain. Saboot: `cat /sys/kernel/sched_ext/state` par `enabled` aata hai.

**Ye page sirf animation to nahi?**
Nahi. Har button asli machine mein command chalata hai. Neeche console mein command, uska jawab aur kernel ka apna message aata hai. CPU ki tasveer kernel ke trace (`sched_switch`) se banti hai. Sirf "How it works" ke numbers misaal hain, aur wahan ye likha bhi hai.

**Docker mein to apna kernel hota hi nahi, phir scheduler kahan laga?**
Sahi, container Docker ka kernel (6.6) share karta hai aur us mein `sched_ext` nahi. Is liye container ke andar QEMU aik poora virtual computer chalata hai jis mein Ubuntu ka 7.0 kernel boot hota hai. Scheduler wahan lagta hai.

**Image aur container mein farq?**
Image tayyar files ka jama hua dabba hai (`osproject-testvm`: Ubuntu, 7.0 kernel, QEMU, compiler). Container us ki chalti hui copy hai (`osproject-ui`). Container mita dein to image rehti hai.

**Flood ke dauran V3 mein aik lambi orange line kyun aayi?**
Ye asli kamzori hai. Flood mein V3 ka P99 aam taur par 0.9 ms ke qareeb raha, lekin dono runs mein aik second ke liye 150 ms tak gaya. Ghaliban aik fori program ghalti se thori der "bhari" gina gaya, phir line mein peeche chala gaya. Wajah humne sabit nahi ki, is liye "ghaliban" hi kahein.

**Bhari kaam band karein to aam delay (P50) barh kyun jata hai?**
Ye EEVDF aur hamare teeno versions mein aik jaisa hota hai (taqreeban 0.2 ms), is liye kisi scheduler ki wajah nahi. Ghaliban khali CPU so jata hai aur usay jagane mein waqt lagta hai, virtual machine mein aur zyada. Humne isay alag se napa nahi.

**System crash ho gaya to?**
Teen safety layers hain: verifier kharab code load nahi hone deta, watchdog atke hue scheduler ko nikaal deta hai, aur `sched_ctl` mar bhi jaye to kernel khud EEVDF par wapas aata hai. Teeno humne test kiye hain. Haan, "zero risk" kehna ghalat hoga: kernel mein apne bugs ho sakte hain.

**`nice` command se ye kaam kyun nahi kar lete?**
Ho sakta hai, aur humne isay bhi napa hai (`eevdf-nice`). Lekin `nice` mein insaan ko batana parta hai ke kaunsa program bhari hai. Hamara scheduler khud pehchanta hai. Numbers report mein hain.

**Naive version default Linux se bura kyun hai?**
Kyunke wo chalte hue task ko rokta nahi, aur har batch task 20 ms leta hai. VIP line mein sab se aage ho kar bhi intezar karta hai.

**Deadline se starvation kaise khatam hoti hai?**
Intezar karne wale task ka number nahi badalta. Jo chalte hain unka number barhta rehta hai. To der sawer intezar wala sab se chota ho jata hai.

**Float kyun istemal nahi kiya?**
Kernel ke andar eBPF mein mana hai. Is liye `0.75*old + 0.25*new` ki jagah `(old*3 + new) >> 2`.

**Verifier ne kabhi roka?**
Haan. Array ka index check karne ke bawajood compiler ne check aur access ko alag kar diya, to verifier ko yaqeen nahi hua. Humne array ko BPF map bana diya jahan lookup khud had check karta hai.

**VirtualBox mein kya masla aaya?**
VirtualBox Ubuntu ko batata hai ke har CPU ka apna L3 cache hai, jabke asal mein aik hi hai. Hum ne ye `stolen` column mein numbers dekh kar pakra. Scheduler 4 alag lines bana raha tha. Ab `sched_ctl` is ghalat naqshay ko pehchan kar aik hi group banata hai.

**Auto-tuning mein kya seekha?**
Pehle hum slice ko chota karte the. Us se lag barha, kyunke batch task guard poora hone se pehle hi khatam ho jata tha aur preemption hoti hi nahi thi. Phir humne guard ko tune kiya, aur wo kaam kar gaya.

**Per-LLC queue ka faida dikhao.**
Is laptop par nahi dikha sakte: aik hi L3 cache hai. Work stealing sahi kaam karta hai, ye humne 2 L3 wali naqli (QEMU) machine par test kiya. Speed ka daawa nahi karte.

**Ye idea aapka apna hai?**
Buniyadi idea naya nahi: `scx_lavd` aur `scx_bpfland` bhi interactive tasks ko pehchante hain, aur hamare code ka dhancha kernel ke `scx_simple` example se shuru hua. Hamara kaam: teen versions ka design, tuning, safety tests aur imandaar comparison.

## 8. Proposal mein ye theek kar lein

1. **Syrup** paper Cornell/MIT ka nahi, **Stanford** ka hai.
2. References ki list likhi hi nahi gayi. Report mein mukammal list hai, wahan se le lein.
3. "Zero crashes" ki jagah "kernel khud default scheduler par wapas aata hai".
4. "Proving improvement" ki jagah "measuring".
5. `nice` wala comparison baseline mein add karein.
6. Per-LLC ka performance faida is hardware par napa nahi ja sakta, ye saaf likhein.

## 9. Masla aaye to

| Masla | Hal |
|---|---|
| `mount: unknown filesystem type 'vboxsf'` | `sudo apt install virtualbox-guest-utils` phir VM restart |
| `This kernel has no sched_ext` | `sudo apt update && sudo apt full-upgrade`, phir VM restart |
| `Needs sched_ext, with no scheduler loaded` | Doosre terminal mein `sched_ctl` chal raha hai, wahan `Ctrl+C` |
| `make` mein vmlinux.h ka error (kernel update ke baad) | `make clean && make` |
| Page par "No connection" | Kaali window band ho gayi. `start-ui.cmd` dobara chalayein, ya `Recording` dabayein |
| Page khula magar machine start nahi hoti | VirtualBox band karein, phir `docker logs osproject-ui` dekhein |
| Numbers har dafa bohat alag | Windows par baqi programs band karein, VM ko 4 CPU dein |

## 10. Aapko kya samajhna zaroori hai

Code tayyar hai, lekin viva mein sawal **aap** se honge. Is tarteeb se parhein:

1. Ye guide, khaas taur par section 4 aur 7.
2. `src/sched_adaptive.bpf.c`. Is mein har function ke upar comment hai. Ali ke liye sab se zaroori: `set_deadline`, `try_preempt`, `adaptive_dispatch`.
3. `src/sched_ctl.c`. Usman ke liye sab se zaroori: `read_topology`, `tune_guard`.
4. Khud tajurba karein: `-g 100` aur `-g 4000` laga kar farq dekhein.

Apne course ke rules bhi dekh lein ke AI ki madad batani hai ya nahi.
