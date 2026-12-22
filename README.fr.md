# freecode (français)

Poste de travail IA pour le code, pour macOS (Intel et Apple Silicon), Windows et Linux. Discute avec des modèles libres qui tournent sur ton Mac via [Ollama](https://ollama.com), ou ajoute ta propre clé API (OpenAI, Claude, OpenRouter, Groq, Gemini, DeepSeek, toute API compatible OpenAI). Le **mode Code** lit et modifie les fichiers d'un dossier de projet, avec ton accord.

## Installer

Télécharge le fichier de ton système depuis la page **Releases** du dépôt, ou construis-le :

```bash
git clone https://github.com/TON-NOM/freecode.git && cd freecode
./scripts/build-dmg.sh      # crée dist/freecode-<version>.dmg
```

Première ouverture : clic droit sur l'app → Ouvrir (elle n'est pas signée par Apple).

## Onglet Code
Bouton « + » → **Nouvelle session Code** (⌘⇧N). L'assistant peut lister, lire et chercher dans le dossier du projet, créer ou modifier des fichiers (tu vois les changements, tu autorises, tu peux annuler) et lancer des commandes (toujours soumises à ton accord). Il ne sort jamais du dossier du projet, ne lit pas les fichiers de secrets (`.env`, clés privées) et ne touche pas à `.git`.
Les petits modèles locaux (≤ 3B) suivent mal les outils : préfère un modèle cloud ou un modèle local d'au moins 7B.

## Modèles gratuits
- **En local**, sans limite : le catalogue des Réglages (Qwen, DeepSeek, Llama, Gemma, Phi). Avec 8 Go de RAM, reste vers 4 milliards de paramètres ou moins.
- **Hébergés et gratuits** (limités ; les offres changent) : Réglages → Fournisseurs cloud → préréglage (OpenRouter, Groq, Gemini, Cerebras, Mistral…), puis colle ta clé gratuite.

## Vitesse
Le modèle local est préchargé en mémoire au démarrage et gardé 30 minutes. Les réponses sont courtes par défaut. Sur un processeur sans carte graphique, un modèle de 3B produit environ 9 tokens par seconde : un modèle plus petit (1,5B) ou un modèle cloud gratuit répond bien plus vite.

Licence MIT. Voir `SECURITY.md`, `CONTRIBUTING.md`, `CHANGELOG.md`.
