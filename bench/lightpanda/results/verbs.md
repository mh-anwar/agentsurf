| case | verb | lightpanda | problem | chrome | sim | tokens lp/chrome | ms lp/chrome |
|---|---|---|---|---|---|---|---|
| open | open | works |  | works | 1 | 1947/1947 | 777/2389 |
| open-docs | open | works |  | works | 1 | 1527/1527 | 383/466 |
| click | click | works |  | works | 1 | 422/422 | 689/809 |
| click-shadow | click | works |  | works | 1 | 378/378 | 770/3300 |
| tabs-widget | click+wait | works |  | works | 1 | 333/333 | 2041/2241 |
| fill-login | fill+click | works |  | works | 1 | 328/328 | 998/1379 |
| form-controls | fill+select+check+submit | works |  | works | 1 | 331/331 | 1912/3426 |
| upload | upload | works |  | works | 1 | 440/440 | 1004/1153 |
| press | fill+press | works |  | works | 1 | 591/591 | 978/1189 |
| search | search | works |  | works | 1 | 1505/1505 | 830/1238 |
| find | find | works |  | works | 1 | 159/159 | 793/927 |
| records | records | works |  | works | 1 | 943/943 | 399/571 |
| js | js | works |  | works | 1 | 799/799 | 675/774 |
| back | back | works |  | works | 1 | 277/277 | 1032/1370 |
| tabs | tab | LOUD | second tab not listed | works | 0.25 | 74/122 | 382/1677 |
| expect-text | expect | works |  | works | 1 | 787/787 | 401/755 |
| shot | shot | LOUD | screenshot failed | works | 0.88 | 796/793 | 382/803 |
| pdf | pdf | works |  | works | 0.92 | 823/823 | 570/910 |
| frames | open (iframes) | SILENT | missing same-origin frame code | works | 0.8 | 279/286 | 380/789 |
| spa | open (React SPA) | works |  | works | 1 | 1454/1454 | 886/1854 |
| hidden | open (hidden text) | works |  | works | 1 | 63/63 | 363/1151 |
| dialog | click (confirm) | SILENT | missing confirm() accepted | works | 0.71 | 54/54 | 638/885 |
| popup | click (window.open) | works |  | works | 0.83 | 42/72 | 686/1779 |
| download | click (download) | SILENT | missing "downloaded x.bin" | works | 0.29 | 41/73 | 760/891 |
| emulate | emulate | SILENT | missing [true,"Europe/Paris"] | works | 0.71 | 63/63 | 1015/1228 |
| overflow | overflow | works |  | works | 0.33 | 65/65 | 380/562 |
| expect-overflow | expect(overflow=0) | works |  | works | 0.56 | 101/101 | 398/567 |
| audit | audit | works |  | works | 0.7 | 219/199 | 397/710 |
| expect-audit | expect(audit=0) | works |  | works | 0.77 | 264/244 | 387/635 |
| two-sessions | two sessions at once | | session 1 ok=true; session 2 ok=false: ✗ open('http://127.0.0.1:44431/docs') — Target.createBrowserContext: Cannot have more than one browser context at a time / note: engine: chrome | | | | |
