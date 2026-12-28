# Velvo Privacy Policy

*Effective date: 27 December 2026* · [Türkçe](#velvo-gizlilik-politikası)

**Velvo has no server or analytics. It stores your settings on your TV.**

## What is stored on your TV

The app keeps the following in its own local storage on the TV:

- Your playlist details:
  - for Xtream, the server address, username and password
  - for M3U, the playlist URL
- Profiles: name and color
- Your preferences: interface language, preferred audio and subtitle language, automatic English subtitle downloads, subtitle style and home screen rows
- Watch progress, My List, and the audio/subtitle choice you made for each series
- For Xtream accounts, the picture size of up to 200 movies and episodes you played, per profile: their ID numbers in your playlist, file container, width and height, and hashes of the title with its year and of the IMDb ID. Velvo uses them to label versions and does not send them anywhere.
- An optional OMDb API key and cached movie ratings
- An optional OpenSubtitles API key and downloaded subtitles. When you enter a new key, Velvo stores a random code on the TV to associate download limits with that key. The code stays on the TV. Velvo stores identity and edition metadata with automatically downloaded subtitles to check that they still match the copy you play. Subtitles you save yourself are stored with a random value for the account in use, so another account does not see them.
- For automatic English subtitles, which OpenSubtitles files Velvo downloaded, per profile, for up to four accounts and 300 movie copies and episodes each: up to ten file numbers for each copy, with the date and the same identity and edition metadata, which includes the title. This keeps it from downloading them again. To recognize an account you return to, Velvo keeps a short code instead of your login. It is made from the server's address, your username and a random value that differs for each profile. Your password and playlist address are not part of the record. The code cannot simply be read back, but someone with access to the TV's storage who already guesses a server and username could test the guess. The code is made only for a server address without a path and for the usual `get.php` playlist address, together with its scheme, port and format. Any other address may contain a secret, so nothing is made from it. A random value set at sign-in is used instead, so signing in again starts a new record and the old one is removed at the next automatic download. That value is stored with your playlist details. If OpenSubtitles says your downloads are used up, Velvo also stores when to ask again. Neither is sent anywhere.
- If you pair a Mac for scene facts: its address in your home network, the name in its certificate, the public CA certificate if you entered one, an access token and the names of the services it uses, for this TV, and what you permitted, per profile. A permission ends when you pair again or the Mac changes its services. If the Mac no longer accepts the TV, Velvo deletes the pairing and the current profile's permission at the next press. Facts already shown are kept only in memory, for up to 30 minutes and without subtitle lines, and shown again only after the Mac has confirmed that its services are the same.
- If you also allow **Keep video in memory for the picture**, which is off by default and offered only with the picture permission, Velvo's own service on the TV keeps up to 24 MiB of the compressed video that a movie or episode receives while it plays. It does this only for files that could give a picture. When you press **Scene facts**, one small picture of the paused moment is made from it on the TV, which briefly takes some more memory. Without that press nothing is decoded. The video is never written to storage or sent, and nothing extra is requested from your provider. It is dropped when you seek, change the title or sound track, lose the connection, leave the player, switch account or profile, or turn off this permission or one it depends on.

## Where the app connects

Velvo has no server of its own. It only connects to:

1. **The server or playlist you entered**, and the streams it lists. Velvo checks track information while you browse. For supported MP4 and MKV files, opening details or focusing a Continue Watching tile can load the index and up to 4 MiB near the playback position. The local relay keeps one completed MP4 index in TV memory for up to five minutes.
2. **Image addresses provided by your playlist**, such as posters and channel logos. These may be hosted by third parties, for example TMDB (`image.tmdb.org`).
3. **The YouTube app.** If you press the trailer button, the TV's YouTube app opens with that video.
4. **OMDb**, if you save an OMDb API key in Settings. To find movie ratings, Velvo sends that key and either the movie's IMDb ID or its title and release year to OMDb. If a lookup fails, Velvo can check your playlist provider's movie details and search OMDb again for a match.
5. **OpenSubtitles**, if you configure an API key. With English selected as the preferred subtitle language, Velvo can automatically send the title, year, language and episode numbers once a movie or episode is playing and no embedded or saved English track is available. Velvo uses the API key to search for matching subtitles and download up to three for each movie copy or episode, or up to ten in total if you choose **Check more subtitles**. It compares them on the TV with the subtitle timing inside the video and keeps only the best one. The comparison itself sends nothing. This automatic setting is on by default and can be turned off for each profile in **Settings → Language and subtitles**. Manual searches can also include a file fingerprint and file size.
6. **Your own Mac**, if you run the optional scene facts service (`companion/scene-facts`) there and pair it. Nothing is sent until you press **Scene facts**. Then Velvo first asks the Mac, with its access token only, which services it uses. If they are the ones you were asked about, Velvo sends the Mac the title and up to two alternative titles, year, IMDb ID, edition, season and episode, the time and the length. Up to two subtitle lines already shown go to it only if you permitted them, and stay there. The connection is encrypted, and nothing is sent unless the Mac proves itself with a valid certificate. There is no unencrypted fallback. Others in your home network can still see that the TV talks to the Mac and the name in its certificate. A certificate from a public authority also puts that name in public logs. Velvo leaves out text that looks like an address, a login or a token, or that contains a part of your playlist's login or address. It never sends the Mac your playlist, account, profile, history or stream addresses. The Mac keeps search answers in memory for up to a day. It keeps no picture, unless you permit **Show the picture on the Mac** (below), which keeps one for a short time. Its API keys stay on it. If you look for sources for your notes in a T3 Code, Claude or Codex thread of your own, what you type there goes to the provider behind it, under the account that thread uses. Its settings decide how long it is kept and whether it may be used for training. Velvo and the Mac service start no such thread and send nothing to it. With `local on` in the Mac service, the Mac contacts none of these. It recognizes things in the paused picture itself, with Apple Vision, or with a Qwen3-VL model on the Mac if the person who runs the service chose that, and uses its own notes only. Velvo names which one when it asks, and a permission for one does not count for the other. If you permitted it for your profile, each press of **Scene facts** then sends the Mac up to one small picture of that moment without asking again. None is sent if the TV still remembers the answer or gets no picture. The Mac processes the picture in memory and drops it unless you allow the preview described below. If you choose Qwen3-VL, a local Swift program redraws the picture first. Only the Qwen process runs in a sandbox that blocks network access and file writes. A separate permission, **Show the picture on the Mac**, exists only if the person who runs the service turned on its preview. With it, that person can look at the picture for up to five minutes and write it to a private file that is deleted after five minutes. A new press from any paired TV ends the earlier picture and its file. If you turn the permission off on the TV, the Mac learns of it only with the next press. Until then the picture can be ended on the Mac, by discarding it or removing the TV. If the Mac or the service crashes, the file stays until the service is started again. A terminal that records its contents, or a backup, can keep a copy. If they attach the file to a thread in T3 Code, T3 Code and the provider of that thread receive the picture, may keep it and may charge for it. Velvo and the Mac service never do that themselves. Otherwise the Mac contacts other services only if you turned that on there and permitted it on the TV for your profile:
   - **Brave Search** gets the title or an alternative one, year, season and episode, and at most one recognized word such as "lighthouse".
   - **Wikidata** (www.wikidata.org, run by the Wikimedia Foundation) gets the title, then requests for the public records it found, by their numbers. Among them are the places of the one film or series that your Mac picked. It gets no year, IMDb ID, episode, edition, time, subtitle line, picture or recognized word. Those numbers can still tell Wikimedia which of several titles with the same name was picked. The requests name the program and this project's page. Like any website, it sees your home's internet address and when you asked. If you also permitted the picture, your Mac looks at it itself, and it does not leave the Mac. A title with signs that are common in names of files and addresses, such as a dot, slash, colon or hyphen, is not sent. A private name in place of a title that is made of plain words cannot be told from one, and would be sent. This is used instead of Brave Search and Anthropic, never together with them.
   - **Anthropic** gets one small picture of the paused scene, without the title, only if you set it up and permitted the picture. It gets no subtitle lines. Many TVs do not let Velvo read a picture, and then none is sent.

These services are run by your provider or by third parties, and their own privacy policies apply.

## What Velvo does not do

- It has no analytics, crash reporting, advertising or tracking.
- It requires no account and sets no cookies.
- It does not sell, share or receive any personal data.

## TV system services

Velvo uses webOS system services on the TV to select subtitle and audio tracks and to open the YouTube app. These requests are handled by the TV itself. LG's own privacy policy covers the TV and its services.

## Deleting your data

- **Settings → IPTV account → Sign out** removes your playlist details. Signing out or changing accounts also stops Velvo from using the saved picture sizes and downloaded subtitles for that account, also if you sign in to it again later. They stay on the TV until new ones replace them, the profile is deleted or Velvo is uninstalled. Subtitles you saved yourself remain available if you change only the password of the same account. For an M3U playlist this needs an address with one username and one password field and no other difference. The record of downloaded files also stays, and counts again only if you return to that account with the same profile. For the unusual addresses described above it counts on only after a change of the password alone. When a fifth account is added, the one with the oldest last download is dropped.
- **Settings → Movie Ratings → Remove key** removes the OMDb key and clears cached scores.
- **Settings → Scene facts → Remove pairing** removes the Mac's address, certificate details and token from the TV. To end access on the Mac too, run `node cli.js revoke all` there. The keys, settings and notes on the Mac are in `~/.config/velvo-scene-facts`. Delete that folder to remove them.
- **Deleting a profile** removes that profile's preferences, progress, list, track choices, saved picture sizes, downloaded subtitles and their download records.
- **Uninstalling Velvo** removes everything it stored.

## Children

Velvo is not directed at children and collects no data from anyone.

## Changes and contact

Changes to this policy are published in this repository with a new effective date. Questions can be asked through the project's [GitHub issues](https://github.com/FTanBorn/velvo/issues).

---

# Velvo Gizlilik Politikası

*Yürürlük tarihi: 27 Aralık 2026* · [English](#velvo-privacy-policy)

**Velvo'nun sunucusu veya analiz hizmeti yoktur. Ayarların TV'nde saklanır.**

## TV'nde saklananlar

Uygulama aşağıdakileri TV'deki kendi yerel depolamasında tutar:

- Liste bilgilerin:
  - Xtream için sunucu adresi, kullanıcı adı ve şifre
  - M3U için liste adresi
- Profiller: ad ve renk
- Tercihlerin: arayüz dili, tercih edilen ses ve altyazı dili, otomatik İngilizce altyazı indirme, altyazı görünümü ve ana sayfa satırları
- İzleme ilerlemesi, Listem ve her dizi için yaptığın ses/altyazı seçimi
- Xtream hesaplarında, her profil için oynattığın en fazla 200 film ve bölümün görüntü boyutu: listendeki kimlik numaraları, dosya türü, genişlik ve yükseklik ile yıl dahil adın ve IMDb kimliğinin karma (hash) değerleri. Velvo bunları sürümleri etiketlemek için kullanır ve hiçbir yere göndermez.
- İsteğe bağlı OMDb API anahtarı ve önbelleğe alınan film puanları
- İsteğe bağlı OpenSubtitles API anahtarı ve indirilen altyazılar. Yeni bir anahtar girdiğinde Velvo, indirme sınırlarını bu anahtarla eşleştirmek için TV’de rastgele bir kod saklar. Bu kod yalnızca TV’de kalır. Velvo, otomatik indirilen altyazıların oynattığın kopyayla hâlâ eşleştiğini denetlemek için kimlik ve sürüm bilgilerini bunlarla birlikte saklar. Kendi kaydettiğin altyazılar, kullanılan hesaba ait rastgele bir değerle saklanır; böylece başka bir hesap onları görmez.
- Otomatik İngilizce altyazılar için indirilen OpenSubtitles dosyaları, her profilde en fazla dört hesap ve her hesapta 300 film kopyası ve bölüm için: her kopya için en fazla on dosya numarası, tarih ve başlık dahil aynı kimlik ve sürüm bilgileri. Velvo böylece aynı dosyaları yeniden indirmez. Geri döndüğün hesabı tanımak için giriş bilgilerin yerine kısa bir kod saklar. Bu kod sunucunun adresinden, kullanıcı adından ve her profilde farklı olan rastgele bir değerden üretilir. Şifren ve liste adresin bu kayıtta yer almaz. Kod doğrudan geri okunamaz, ancak TV'nin depolamasına erişebilen ve sunucuyla kullanıcı adını zaten tahmin eden biri tahminini sınayabilir. Kod yalnızca yol içermeyen sunucu adresleri ve olağan `get.php` liste adresi için, protokol, bağlantı noktası ve biçimle birlikte yapılır. Başka adresler gizli bilgi içerebileceğinden onlardan hiçbir şey üretilmez. Bunun yerine giriş yapıldığında belirlenen rastgele bir değer kullanılır. Yeniden giriş yapmak bu yüzden yeni bir kayıt başlatır, eskisi bir sonraki otomatik indirmede silinir. Bu değer liste bilgilerinle birlikte saklanır. OpenSubtitles indirme hakkının bittiğini bildirirse ne zaman yeniden sorulacağı da saklanır. Bunlar hiçbir yere gönderilmez.
- Sahne bilgisi için bir Mac eşleştirirsen: bu TV için Mac'in ev ağındaki adresi, sertifikasındaki ad, girdiysen genel CA sertifikası, erişim anahtarı ve kullandığı hizmetlerin adları, her profil için de verdiğin izinler. Yeniden eşleştirdiğinde ya da Mac hizmetlerini değiştirdiğinde izinler sona erer. Mac TV'yi artık kabul etmiyorsa Velvo bir sonraki basışta eşleştirmeyi ve o profilin iznini siler. Gösterilen bilgiler yalnızca bellekte, en fazla 30 dakika ve altyazı satırları olmadan tutulur. Yalnızca Mac hizmetlerinin aynı olduğunu doğruladıktan sonra yeniden gösterilir.
- **Görüntü için videoyu bellekte tut** iznini de verirsen, Velvo'nun TV'deki kendi hizmeti film ya da bölüm oynarken gelen sıkıştırılmış videonun en çok 24 MiB kadarını bellekte tutar. Bu izin varsayılan olarak kapalıdır ve yalnızca görüntü izniyle birlikte sunulur. Yalnızca görüntü verebilecek dosyalarda uygulanır. **Sahne bilgisi**'ne bastığında duraklatılan anın tek bir küçük görüntüsü bundan TV'de hazırlanır; bu kısa süreyle biraz daha bellek kullanır. Basmazsan hiçbir şey çözülmez. Video hiçbir zaman diske yazılmaz ya da gönderilmez ve sağlayıcından fazladan bir şey istenmez. Sardığında, yapımı ya da ses kanalını değiştirdiğinde, bağlantı koptuğunda, oynatıcıdan çıktığında, hesap ya da profil değiştirdiğinde veya bu izni ya da bağlı olduğu bir izni kapattığında silinir.

## Uygulamanın bağlandığı yerler

Velvo'nun kendine ait bir sunucusu yoktur. Uygulama yalnızca şunlara bağlanır:

1. **Girdiğin sunucu ya da liste** ve listedeki yayınlar. Velvo, gezinirken ses ve altyazı bilgilerini kontrol eder. Desteklenen MP4 ve MKV dosyalarında ayrıntıları açtığında veya Kaldığın Yerden Devam Et satırındaki bir içeriğe odaklandığında dizini ve oynatma noktasına yakın en fazla 4 MiB veriyi önceden yükleyebilir. Yerel hizmet tek bir tamamlanmış MP4 dizinini TV belleğinde en fazla beş dakika tutar.
2. **Listenin verdiği görsel adresleri** (afişler, kanal logoları). Bunlar üçüncü taraf sunucularda olabilir, örneğin TMDB (`image.tmdb.org`).
3. **YouTube uygulaması.** Fragman düğmesine basarsan TV'nin YouTube uygulaması o videoyla açılır.
4. **OMDb**, Ayarlar'da bir OMDb API anahtarı kaydedersen kullanılır. Film puanlarını bulmak için anahtar ve filmin IMDb kimliği veya adı ve çıkış yılı OMDb'ye gönderilir. Eşleşme bulunamazsa Velvo, yayın sağlayıcından film ayrıntılarını alıp OMDb'de yeniden arama yapabilir.
5. **OpenSubtitles**, bir API anahtarı kaydettiğinde kullanılır. Tercih edilen altyazı dili İngilizce ise ve gömülü ya da kayıtlı bir İngilizce altyazı yoksa, film veya bölüm oynatılmaya başladıktan sonra Velvo başlığı, yılı, dili ve bölüm numaralarını otomatik olarak gönderebilir. Eşleşen altyazıları aramak ve her film kopyası veya bölüm için en fazla üç, **Daha fazla denetle** seçeneğini seçersen toplam en fazla on altyazı indirmek için API anahtarın kullanılır. Velvo bunları TV'de, videonun içindeki altyazıların zamanlamasıyla karşılaştırır ve yalnızca en iyisini saklar. Karşılaştırma hiçbir şey göndermez. Bu ayar varsayılan olarak açıktır ve **Ayarlar → Dil ve altyazı** bölümünde her profil için kapatılabilir. Elle yapılan aramalar dosya parmak izini ve boyutunu da içerebilir.
6. **Kendi Mac'in**, isteğe bağlı sahne bilgisi hizmetini (`companion/scene-facts`) orada çalıştırıp eşleştirirsen kullanılır. **Sahne bilgisi**'ne basmadan hiçbir şey gönderilmez. Bastığında Velvo önce yalnızca erişim anahtarıyla Mac'e hangi hizmetleri kullandığını sorar. Bunlar sana sorulanlarla aynıysa Mac'e yapımın adını ve en fazla iki diğer adını, yılını, IMDb kimliğini, sürümünü, sezon ve bölümünü, zamanı ve süreyi gönderir. Gösterilmiş en fazla iki altyazı satırı yalnızca izin verdiysen gider ve Mac'te kalır. Bağlantı şifrelidir ve Mac geçerli bir sertifikayla kendini kanıtlamadıkça hiçbir şey gönderilmez. Şifresiz bir yedek yol yoktur. Ev ağındaki başkaları yine de TV'nin Mac'le konuştuğunu ve sertifikadaki adı görebilir. Genel bir kurumdan alınan sertifikadaki ad ayrıca herkese açık kayıtlarda yer alır. Velvo adres, giriş bilgisi ya da anahtar gibi görünen ya da listenin giriş bilgilerinden veya adresinden bir parça içeren metni göndermez. Listeni, hesabını, profilini, geçmişini ya da yayın adreslerini Mac'e hiçbir zaman göndermez. Mac arama yanıtlarını en fazla bir gün bellekte tutar. Görüntü saklamaz; yalnızca aşağıdaki **Görüntüyü Mac'te göster** iznini verirsen bir görüntüyü kısa süre tutar. API anahtarları Mac'te kalır. Notların için kaynakları kendi T3 Code, Claude ya da Codex oturumunda ararsan, oraya yazdıkların, o oturumun kullandığı hesapla arkasındaki sağlayıcıya gider. Ne kadar saklandığını ve eğitimde kullanılıp kullanılmayacağını o hesabın ayarları belirler. Velvo ve Mac'teki hizmet böyle bir oturum başlatmaz ve oraya hiçbir şey göndermez. Mac hizmetinde `local on` seçiliyse Mac bunların hiçbirine bağlanmaz. Duraklatılan görüntüdeki nesneleri Apple Vision ile, hizmeti çalıştıran kişi seçtiyse Mac'teki bir Qwen3-VL modeliyle kendisi tanır ve yalnızca kendi notlarını kullanır. Velvo izin isterken hangisi olduğunu yazar ve biri için verilen izin diğeri için geçmez. Profilin için izin verdiysen **Sahne bilgisi**'ne her basışta o anın en fazla bir küçük görüntüsü yeniden sorulmadan Mac'e gider. TV yanıtı hâlâ hatırlıyorsa ya da görüntü alamıyorsa hiçbiri gönderilmez. Mac görüntüyü bellekte işler ve aşağıdaki önizlemeye izin vermediğin sürece siler. Qwen3-VL seçilirse önce Mac’teki bir Swift programı görüntüyü yeniden çizer. Yalnızca Qwen süreci ağ erişimini ve dosya yazmayı engelleyen bir korumalı alanda çalışır. Ayrı bir izin olan **Görüntüyü Mac'te göster** yalnızca hizmeti çalıştıran kişi önizlemeyi açtıysa sunulur. Bu izinle o kişi görüntüye en fazla beş dakika bakabilir ve onu beş dakika sonra silinen özel bir dosyaya yazabilir. Eşleştirilmiş herhangi bir TV'den gelen yeni bir basış önceki görüntüyü ve dosyasını siler. İzni TV'de kapatırsan Mac bunu ancak bir sonraki basışta öğrenir. O zamana kadar görüntü Mac'te atılarak ya da TV'nin erişimi kaldırılarak silinebilir. Mac ya da hizmet çökerse dosya, hizmet yeniden başlatılana kadar kalır. İçeriğini kaydeden bir terminal ya da bir yedekleme kopyasını saklayabilir. Dosyayı T3 Code'daki bir oturuma eklerse T3 Code ve o oturumun sağlayıcısı görüntüyü alır, saklayabilir ve ücret alabilir. Velvo ve Mac'teki hizmet bunu kendiliğinden hiçbir zaman yapmaz. Diğer durumda Mac başka hizmetlere yalnızca bunu orada açtıysan ve TV'de profilin için izin verdiysen bağlanır:
   - **Brave Search** yapımın adını ya da diğer adlarından birini, yılı, sezon ve bölümü ve en fazla bir tanınan sözcüğü (ör. "deniz feneri") alır.
   - **Wikidata** (www.wikidata.org, Wikimedia Vakfı işletir) yapımın adını, ardından bulduğu herkese açık kayıtlar için numaralarıyla istekleri alır. Bunların arasında Mac'inin seçtiği film ya da dizinin yerleri de vardır. Yılı, IMDb kimliğini, bölümü, sürümü, anı, altyazı satırını, görüntüyü ya da tanınan sözcüğü almaz. Yine de bu numaralar, aynı adlı yapımlardan hangisinin seçildiğini Wikimedia'ya belli edebilir. İstekler programın adını ve bu projenin sayfasını belirtir. Her web sitesi gibi evinin internet adresini ve isteğin zamanını görür. Görüntüye de izin verdiysen ona Mac'in kendisi bakar ve görüntü Mac'ten çıkmaz. Dosya adlarında ve adreslerde sık görülen nokta, eğik çizgi, iki nokta üst üste ya da kısa çizgi gibi işaretler içeren bir ad gönderilmez. Yapım adının yerinde duran ve düz sözcüklerden oluşan özel bir ad ise ayırt edilemez ve gönderilir. Bu, Brave Search ve Anthropic yerine kullanılır, hiçbir zaman onlarla birlikte değil.
   - **Anthropic**, yalnızca kurduysan ve görüntüye izin verdiysen, duraklatılan sahnenin tek bir küçük görüntüsünü yapımın adı olmadan alır. Altyazı satırlarını almaz. Birçok TV Velvo'nun görüntüyü okumasına izin vermez; o zaman görüntü gönderilmez.

Bu hizmetleri sağlayıcın ya da üçüncü taraflar işletir ve kendi gizlilik politikaları geçerlidir.

## Velvo'nun yapmadıkları

- Analiz, hata raporlama, reklam ya da takip yoktur.
- Üyelik gerektirmez ve çerez kullanmaz.
- Hiçbir kişisel veriyi satmaz, paylaşmaz ya da teslim almaz.

## TV sistem servisleri

Velvo; altyazı ve ses kanalını seçmek ve YouTube uygulamasını açmak için TV'deki webOS sistem servislerini kullanır. Bu istekleri TV'nin kendisi işler. TV ve servisleri için LG'nin kendi gizlilik politikası geçerlidir.

## Verilerini silmek

- **Ayarlar → IPTV hesabı → Hesaptan çık**, liste bilgilerini siler. Hesaptan çıktığında veya hesabı değiştirdiğinde Velvo o hesabın kayıtlı görüntü boyutlarını ve indirilen altyazılarını, daha sonra aynı hesaba yeniden giriş yapsan bile, artık kullanmaz. Bunlar yenileriyle değiştirilene, profil silinene veya Velvo kaldırılana kadar TV'de kalır. Aynı hesabın yalnızca şifresini değiştirirsen kendi kaydettiğin altyazılar kullanılmaya devam eder. M3U listesinde bunun için adreste tek bir kullanıcı adı ve tek bir şifre alanı olmalı, başka hiçbir şey değişmemelidir. İndirilen dosyaların kaydı da kalır ve yalnızca aynı profille o hesaba dönersen yeniden geçerli olur. Yukarıda belirtilen alışılmadık adreslerde sayım yalnızca şifre tek başına değiştiğinde sürer. Beşinci bir hesap eklendiğinde son indirmesi en eski olan hesabın kaydı silinir.
- **Ayarlar → Sahne bilgisi → Eşleştirmeyi kaldır**, Mac'in adresini, sertifika bilgilerini ve erişim anahtarını TV'den siler. Mac tarafında da erişimi bitirmek için orada `node cli.js revoke all` çalıştır. Mac'teki anahtarlar, ayarlar ve notlar `~/.config/velvo-scene-facts` klasöründedir. Silmek için o klasörü sil.
- **Bir profili silmek**, o profilin tercihlerini, ilerlemesini, listesini, kanal seçimlerini, kayıtlı görüntü boyutlarını, indirilen altyazılarını ve bunların indirme kayıtlarını siler.
- **Velvo'yu kaldırmak**, uygulamanın sakladığı her şeyi siler.

## Çocuklar

Velvo çocuklara yönelik değildir ve kimseden veri toplamaz.

## Değişiklikler ve iletişim

Bu politikadaki değişiklikler, yeni bir yürürlük tarihiyle bu depoda yayımlanır. Soruların için projenin [GitHub "issues"](https://github.com/FTanBorn/velvo/issues) bölümünü kullanabilirsin.
