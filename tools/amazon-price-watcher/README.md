# Amazon Price Error Watcher

Outil autonome (zéro dépendance externe au repo) qui surveille une liste de
produits Amazon, détecte les chutes de prix anormales — probables **erreurs de
prix** — et t'alerte avec un lien d'achat direct.

## Ce que ça fait

- Vérifie le prix de chaque produit de ta liste à intervalle régulier.
- Construit un historique de prix local (`data/history.json`).
- Compare chaque nouveau prix à la **médiane des prix observés** (ou au prix
  barré affiché tant qu'il n'y a pas assez d'historique).
- Deux niveaux d'alerte :
  - 💸 **DEAL** : réduction ≥ `dealThresholdPct` (défaut 40 %) ou prix sous
    ton `targetPrice`.
  - 🚨 **PRICE_ERROR** : réduction ≥ `errorThresholdPct` (défaut 70 %) —
    probable erreur de prix.
- Alerte par : console, webhook **Discord** (optionnel), et **ntfy.sh**
  (optionnel — notification push gratuite sur ton téléphone via l'app ntfy).
- Chaque alerte contient le lien de la page produit **et un lien
  "ajouter au panier" en 1 clic** pour acheter immédiatement.

## Ce que ça ne fait pas (volontairement)

Pas d'achat automatique : il faudrait stocker tes identifiants et ta carte
bancaire et contourner les protections d'Amazon — risqué et contraire à leurs
conditions d'utilisation. L'outil te met le produit dans le panier en un clic ;
la validation finale reste ta décision (les erreurs de prix flagrantes sont
d'ailleurs souvent annulées par Amazon avant expédition).

## Installation / lancement

```bash
# à la racine du repo
npm run inst # si pas déjà fait

cd tools/amazon-price-watcher
cp config.example.json config.json
# édite config.json : tes produits (ASIN), tes seuils, ton webhook…

# depuis la racine du repo :
npm run price-watcher           # boucle infinie
npm run price-watcher -- --once # une seule passe (utile en cron)
```

L'**ASIN** d'un produit est le code à 10 caractères visible dans l'URL Amazon :
`https://www.amazon.fr/dp/B0CHX1W1XY` → `B0CHX1W1XY`.

## Configuration (`config.json`)

| Champ                         | Défaut      | Description                                                 |
| ----------------------------- | ----------- | ----------------------------------------------------------- |
| `marketplace`                 | `amazon.fr` | Domaine Amazon à surveiller                                 |
| `checkIntervalMinutes`        | `30`        | Intervalle entre deux passes (min 5)                        |
| `delayBetweenProductsSeconds` | `10`        | Pause entre chaque produit (politesse, min 3)               |
| `dealThresholdPct`            | `40`        | % de réduction pour une alerte DEAL                         |
| `errorThresholdPct`           | `70`        | % de réduction pour une alerte PRICE_ERROR                  |
| `minHistoryPoints`            | `5`         | Observations requises avant de faire confiance à la médiane |
| `alertCooldownHours`          | `6`         | Pas de re-alerte au même prix pendant ce délai              |
| `discordWebhookUrl`           | —           | Webhook Discord (Paramètres du salon → Intégrations)        |
| `ntfyTopic`                   | —           | Topic ntfy.sh (choisis un nom difficile à deviner)          |
| `products[].asin`             | —           | Code produit à 10 caractères                                |
| `products[].label`            | —           | Nom lisible pour les alertes                                |
| `products[].targetPrice`      | —           | Prix cible : alerte dès que le prix passe dessous           |

## Comment la détection évite les faux positifs

- La référence est la **médiane** de tes propres observations, pas le prix
  barré (souvent gonflé par les vendeurs) — le prix barré n'est utilisé que
  tant que l'historique est insuffisant, et l'alerte le signale alors
  explicitement.
- Le nouveau prix est évalué **avant** d'être ajouté à l'historique, pour que
  l'anomalie ne tire pas sa propre référence vers le bas.
- Cooldown d'alerte : pas de spam tant que le prix ne bouge pas.

## Limites

- Le parsing du HTML d'Amazon est fragile par nature : si Amazon change sa
  mise en page ou sert un captcha (l'outil ralentit alors automatiquement),
  certains passages peuvent échouer. Un intervalle raisonnable (≥ 30 min) et
  peu de produits limitent fortement ce risque.
- Le scraping automatisé n'est pas couvert par les conditions d'utilisation
  d'Amazon — usage personnel, fréquence modérée.
