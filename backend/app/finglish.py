import re

from .track_identity import normalized

# Reversible spellings for common names and words. Approximate transliteration
# outside this vocabulary is used only to propose candidates, never to save.
_WORDS = dict(pair.split(":") for pair in """
علی:ali محمد:mohammad رضا:reza مجید:majid مهدی:mehdi محسن:mohsen احمد:ahmad امیر:amir
روزبه:roozbeh میثم:meysam بابک:babak حسین:hossein معین:moein ابی:ebi ابراهیمی:ebrahimi
رضوی:razavi منتظری:montazeri یگانه:yeganeh بمانی:bemani شادمهر:shadmehr هایده:hayedeh
من:man تو:to عشق:eshgh عاشق:ashegh هوای:havaye دلم:delam دل:del شب:shab بارون:baroon
بیا:bia برگرد:bargard جان:jan جون:joon دارم:daram دوست:doost دارمت:daramet نیستی:nisti
بده:bede تغییر:taghir تغییرم:taghiram فکر:fekr ماهی:mahi اسم:esm اسمت:esmet که:ke
میاد:miad با:ba از:az به:be برای:baraye نگو:nagoo نرفتی:narafti مهر:mehr
مسعود:masoud صادقلو:sadeghloo صادقی:sadeghi سهیل:soheil مهرزادگان:mehrzadegan
ناجی:naaji آرشین:arshin جهانبخش:jahanbakhsh عرشیاس:arshiyas
علیرضا:alireza قربانی:ghorbani مجتبی:mojtaba رمضانی:ramezani مهرداد:mehrdad ملکی:maleki
همایون:homayoun شجریان:shajarian احسان:ehsan خواجه:khaje امیری:amiri فرزاد:farzad
فرزین:farzin چاوشی:chavoshi گوگوش:googoosh داریوش:dariush حامد:hamed
مرتضی:morteza پاشایی:pashaei فرهاد:farhad شروین:shervin حاجی:haji پور:pour
بغل:baghal کردم:kardam اگه:age رفتم:raftam سرم:saram نمیری:nemiri دنیا:donya دنیای:donyaye
دیگه:dige ندارمت:nadaramet بترس:betars شهر:shahre خاکستری:khakestari لطفا:lotfan
گلهای:golhaye بارانخورده:barankhordeh فقط:faghat مادرانه:madaraneh نماهنگ:namahang
و:o یا:ya منو:mano تورو:toro یاد:yad یادت:yadet هنوز:hanooz هم:ham همیشه:hamishe
خودم:khodam خودت:khodet چرا:chera کجا:koja چقدر:cheghadr تنهام:tanham تنها:tanha
تنهایی:tanhayi باران:baran خاطره:khatere چشم:cheshm چشات:cheshat نگاهم:negaham
نیست:nist بود:bood بودی:boodi باش:bash باشی:bashi داری:dari برام:baram
میدونم:midoonam میخوام:mikham نمیشه:nemishe نمیدونم:nemidoonam میشه:mishe
میرم:miram میری:miri میمونی:mimooni میمونم:mimoonam میای:miai رفتی:rafti خونه:khoone
زندگی:zendegi نفس:nafas خوب:khoob بد:bad بی:bi بازم:bazam آخر:akhar اول:aval
رو:ro یه:ye این:in اون:oon روز:rooz لحظه:lahze زمان:zaman نرو:naro بمان:beman
هستم:hastam عاشقم:ashegham عشقمو:eshghamo عشقم:eshgham دلتنگ:deltang دلتنگی:deltangi
بارونی:barooni دریا:darya آسمون:asemoon آروم:aroom آرام:aram بهار:bahar پاییز:paeez
""".split())
_REVERSE = {roman: fa for fa, roman in _WORDS.items()}
_REVERSE.update(naji="ناجی", arshias="عرشیاس", masood="مسعود", sadeghlu="صادقلو",
                sadeghlou="صادقلو", sadeghlo="صادقلو", digeh="دیگه", ageh="اگه",
                mohamad="محمد", mohammadreza="محمدرضا", hosein="حسین", eshq="عشق",
                yegane="یگانه", montazery="منتظری", barun="بارون", roozbeh="روزبه",
                hassein="حسین", shahr="شهر", jahanbakhsh="جهانبخش", nemiry="نمیری")
_ROMAN = dict(zip("ابتثجچحخدذرزژسشصضطظعغفقکگلمنوهیآپ",
                  "a b t s j ch h kh d z r z zh s sh s z t z a gh f gh k g l m n o h i a p".split()))
_PERSIAN = {v:k for k,v in _ROMAN.items()}
_PERSIAN.update(a="ا", t="ت", s="س", z="ز", h="ه", e="", u="و", y="ی", v="و", oo="و", gh="غ", aa="ا")
_FA = re.compile("[آ-ی]")
_COLLAB = re.compile(r"\s+(?:ft\.?|feat\.?|x|and|و|با)\s+|\s*[&,،+]\s*", re.I)


def words(value: str):
    value = normalized(value.replace("‌", "")).replace("ارشیاس", "عرشیاس").replace("چاووشی", "چاوشی")
    parts = value.split()
    i = 0
    while i < len(parts):
        part = parts[i]
        if i + 1 < len(parts):
            joined = part + parts[i+1]
            if joined in _WORDS or joined in _REVERSE:
                part = joined
                i += 1
        yield part
        i += 1


def roman_word(text):
    if text in _REVERSE:
        text = _REVERSE[text]
    if text in _WORDS:
        return _WORDS[text]
    if not _FA.search(text):
        return text
    # Common affixes in words not covered by the pronunciation dictionary.
    for prefix, roman in (("نمی", "nemi"), ("می", "mi")):
        if text.startswith(prefix) and len(text) > len(prefix) + 1:
            return roman + "".join(_ROMAN.get(c, c) for c in text[len(prefix):])
    return "".join(_ROMAN.get(c, c) for c in text)


def persian_word(text):
    if text in _REVERSE:
        return _REVERSE[text]
    if _FA.search(text):
        return text
    units = re.findall("kh|sh|ch|gh|zh|oo|aa|.", text)
    return "".join(_PERSIAN.get(c, c) for c in units)


def alternate_script(value: str) -> str:
    convert = roman_word if _FA.search(value) else persian_word
    return " ".join(convert(w) for w in words(value))


def roman_key(value):
    return "".join(roman_word(w) for w in words(value))


def is_persian_track(track):
    if _FA.search(track.artist + track.title):
        return True
    # Avoid sending ordinary English titles and anonymous files to extra providers.
    return (any(w in _REVERSE and len(w) >= 3 for w in words(track.artist)) and
            any(w in _REVERSE and len(w) >= 2 for w in words(track.title)))


def persian_names(track):
    artists = [" ".join(persian_word(w) for w in words(name)) for name in _COLLAB.split(track.artist)]
    title = " ".join(persian_word(w) for w in words(track.title))
    return artists, title
