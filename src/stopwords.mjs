// Words too common to search or autocomplete on (English, Hindi). Shared by search and suggest.
export const STOP = new Set(`the and for with from that this after over into will says said about what how why who are was were has have had
its new more than all but not you your his her they their them been amid also just can could would should may might our out off
here there when where which while than then now get gets got make makes made take takes one two three four five first last year
years day days week today live latest news update updates video watch photos report know check full top best big key
under between against during before ahead back still even much many most some such only very like onto upon via per vs
is it in on of to at by an as be or if so no do up we he she me my us am
में की के का को से ने पर और है हैं था थी थे लिए एक यह वह ये वो भी तो कर करें करने किया गया गई नहीं बाद साथ अब जब तक कि
हो होगा होगी रहा रही रहे दिया दी जानें देखें बड़ा बड़ी नया नई आज क्या कैसे क्यों`.split(/\s+/));
