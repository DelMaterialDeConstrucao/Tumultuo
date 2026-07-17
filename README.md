# Tumultuo

Mapa de apoio para organizar entregas da **Del Material de Construção**. A aplicação permite definir um ponto de partida, destacar bairros, cadastrar múltiplos endereços e visualizar a rota no mapa.

## Recursos

- mapa escuro e responsivo;
- ponto de partida por geolocalização ou clique no mapa;
- bairros separados por vírgula com demarcação no mapa;
- destaque automático mais forte para bairros com paradas e mais discreto para bairros atravessados pela rota;
- sequência operacional dos bairros sobre o mapa, com cores das rotas e quantidade de entregas;
- busca unificada e tolerante a erros para bairros, ruas e endereços, acessível também por `Ctrl+F`;
- resultados de busca priorizam locais novos, ocultam paradas ativas repetidas e mostram arquivados em uma seção complementar;
- pré-visualização dos resultados no mapa com navegação por mouse ou teclado;
- endereços múltiplos com edição, remoção individual ou em lote e data/hora de cadastro;
- histórico auditável de paradas arquivadas, com pré-visualização e opção de desarquivar;
- arquivamento individual ou em lote de todas as paradas ativas;
- rotas coloridas com distância e duração estimadas;
- linhas de rota finas com contorno, mantendo trajetos próximos visualmente separados;
- agrupamento automático por direção e proximidade, com cada rota iniciando no ponto de partida;
- compartilhamento das rotas e bairros ativos por um link com o parâmetro `share`;
- persistência local no navegador, sem cadastro e sem servidor próprio.

## Executar localmente

Como o projeto é estático, basta servi-lo por HTTP:

```bash
python3 -m http.server 8080
```

Depois abra `http://localhost:8080`. O acesso à geolocalização exige `https` ou `localhost`.

## Publicar no GitHub Pages

Em **Settings → Pages**, selecione **Deploy from a branch**, escolha a branch principal e a pasta raiz (`/`).

## Serviços gratuitos

- [Leaflet](https://leafletjs.com/) para o mapa;
- [OpenStreetMap / Nominatim](https://nominatim.org/) para geocodificação;
- [Photon](https://photon.komoot.io/) para a busca geográfica tolerante a erros;
- [CARTO](https://carto.com/basemaps/) para os tiles escuros;
- [OSRM](https://project-osrm.org/) para estimativa de rota.

As instâncias públicas são adequadas a uso leve e interativo. Para uso comercial intenso, hospede instâncias próprias ou troque os endpoints por provedores compatíveis.
