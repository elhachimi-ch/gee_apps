/**** GEE Annotation UI – African Cities GeoJSON → Start Annotation → Annotate ****/

// Set satellite basemap
Map.setOptions('SATELLITE');

// ── Change this to your name ──
var annotatorName = "Chouaib";

/* ═══════════════════════ CONFIG ═══════════════════════ */
var CLASS_SCHEMA = [
  {id: -1, name: 'Select class'},
  {id: 0, name: 'Informal built-up'},
  {id: 1, name: 'Formal built-up'},
  {id: 2, name: 'Green vegetation'},
  {id: 3, name: 'Water bodies and wetlands'},
  {id: 4, name: 'Bare soil / exposed land'},
  {id: 5, name: 'Other'},
];

// ── Change to your uploaded GeoJSON asset path ──
var CITIES_ASSET = 'projects/climatefiller-427208/assets/african_cities';

var DEFAULT_GEOM_TYPE = 'polygon';

var LAYER_ROI  = 'Annotation area (outline)';

/* ═══════════════════════ CITIES FEATURE COLLECTION ═══════════════════════ */
var citiesFC = ee.FeatureCollection(CITIES_ASSET);

// Draw all city outlines on the map at startup
Map.addLayer(citiesFC.style({color: '#00E5FF', fillColor: '00000000', width: 1}), {}, 'African Cities');
Map.centerObject(citiesFC, 4);

/* ═══════════════════════ STATE ═══════════════════════ */
var sessionFeatures = [];
var currentClass;
var ROI         = null;

var LAYER_SAVED = ui.Map.Layer(ee.FeatureCollection([]), {color: '#ffcc00'}, 'Saved annotations');
Map.layers().add(LAYER_SAVED);

/* ═══════════════════════ DRAWING TOOLS ═══════════════════════ */
var dt = Map.drawingTools();
dt.setShown(true);
dt.setLinked(false);

function resetDrawing() {
  try { dt.stop(); } catch(e) {}
  while (dt.layers().length() > 0) dt.layers().remove(dt.layers().get(0));
}

function setDrawingMode(kind) {
  resetDrawing();
  var mode = (kind === 'point') ? 'point' : 'polygon';
  dt.setDrawModes([mode]);
  dt.setShape(mode);
  dt.draw();
}

function getLatestSketchGeometry() {
  var n = dt.layers().length();
  if (n === 0) return null;
  return dt.layers().get(n - 1).getEeObject();
}

/* ═══════════════════════ UI HELPERS ═══════════════════════ */
function sep() {
  return ui.Panel([], null, {height:'1px', backgroundColor:'#e0e0e0', margin:'8px 0'});
}

function removeLayerByName(name) {
  for (var i = Map.layers().length() - 1; i >= 0; i--) {
    var lyr = Map.layers().get(i);
    if (lyr.getName() === name) Map.layers().remove(lyr);
  }
}

/* ═══════════════════════ START ANNOTATION ═══════════════════════ */
var annotationStatusLabel = ui.Label(
  'Click “Start annotation” to use all uploaded polygons as the annotation area.',
  {color: '#888', fontSize: '11px'}
);

var startAnnotationBtn = ui.Button({
  label: '▶ Start Annotation',
  style: {stretch: 'horizontal'},
  onClick: function() {
    if (!currentClass || currentClass.id === -1) {
      var msg = 'Select a class before starting annotation.';
      annotationStatusLabel.setValue(msg);
      alert(msg);
      return;
    }

    citiesFC.geometry().evaluate(function(geomJson, err) {
      if (err || !geomJson) {
        annotationStatusLabel.setValue('Could not load polygons from the asset.');
        return;
      }

      ROI = ee.Geometry(geomJson).simplify(1);
      removeLayerByName(LAYER_ROI);
      Map.addLayer(
        ee.FeatureCollection([ee.Feature(ROI)]).style({
          color: '#eb2b0e', fillColor: '00000000', width: 2
        }), {}, LAYER_ROI
      );
      //Map.centerObject(citiesFC, 4);
      setDrawingMode(geomTypeToggle.getValue());
      annotationStatusLabel.setValue('Annotation started. Draw inside the uploaded polygons and save.');
      print('Annotation area loaded from uploaded polygons.');
    });
  }
});

/* ═══════════════════════ ANNOTATION LOGIC ═══════════════════════ */
function flattenSessionFeatures() {
  var fcFlat = ee.FeatureCollection([]);
  sessionFeatures.forEach(function(f) {
    var feat = ee.Feature(f);
    var geom = feat.geometry();
    var typ  = ee.String(ee.Algorithms.If(feat.get('geom_type'), feat.get('geom_type'), geom.type()));

    var chunkMulti = ee.FeatureCollection(
      ee.List(geom.coordinates()).map(function(c) {
        return ee.Feature(ee.Geometry.Point(c))
          .copyProperties(feat)
          .set('geom_type', 'Point')
          .set('area_m2', 0);
      })
    );
    var chunkSingle = ee.FeatureCollection([
      feat.set('area_m2', ee.Geometry(geom).area(1))
    ]);
    var chunk = ee.FeatureCollection(
      ee.Algorithms.If(ee.Algorithms.IsEqual(typ, 'MultiPoint'), chunkMulti, chunkSingle)
    );
    fcFlat = fcFlat.merge(chunk);
  });
  return fcFlat;
}

function getFlatCollection() {
  return flattenSessionFeatures().map(function(f) {
    return f.set('area_m2', ee.Geometry(f.geometry()).area(1));
  });
}

function refreshSavedLayer() {
  var fcFlat = flattenSessionFeatures();
  LAYER_SAVED.setEeObject(fcFlat);
  LAYER_SAVED.setVisParams({color: '#ffcc00'});
  fcFlat.size().evaluate(function(n) {
    LAYER_SAVED.setName('Saved annotations (' + n + ')');
  });
}

function saveCurrentGeometry() {
  var geom = getLatestSketchGeometry();
  if (!geom) { print('No geometry found. Draw with the ✏️ toolbar.'); return; }
  if (!ROI)  { print('Click “Start annotation” first.'); return; }
  if (!currentClass || currentClass.id === -1) { alert('Select a class first.'); return; }

  ROI.contains(geom, 1).evaluate(function(isInside) {
    if (!isInside) {
      print('⚠️ Annotation is outside the uploaded polygon area. Please redraw inside the boundary.');
      return;
    }

    geom.type().evaluate(function(gType) {
      var baseProps = {
        class_id:   currentClass.id,
        class_name: currentClass.name,
        annotator:  ee.String(annotatorName),
        timestamp:  ee.Date(Date.now()).format('YYYY-MM-dd HH:mm:ss'),
        geom_type:  gType
      };

      function pushEvaluatedFeatures(fc) {
        fc.toList(1e6).evaluate(function(list) {
          list.forEach(function(fd) { sessionFeatures.push(ee.Feature(fd)); });
          refreshSavedLayer();
          updateAnnotationsTable();
          resetDrawing();
        });
      }

      if (gType === 'MultiPoint') {
        var coords = ee.List(ee.Geometry(geom).coordinates());
        var pointFeatures = ee.FeatureCollection(coords.map(function(c) {
          return ee.Feature(ee.Geometry.Point(c))
            .set(baseProps).set('geom_type', 'Point').set('area_m2', 0);
        }));
        pushEvaluatedFeatures(pointFeatures);

      } else if (gType === 'MultiPolygon') {
        var polygons = ee.List(ee.Geometry(geom).coordinates());
        var polygonFeatures = ee.FeatureCollection(polygons.map(function(coords) {
          var polygon = ee.Geometry.Polygon(coords);
          return ee.Feature(polygon)
            .set(baseProps)
            .set('geom_type', 'Polygon')
            .set('area_m2', polygon.area(1));
        }));
        pushEvaluatedFeatures(polygonFeatures);

      } else {
        var f = ee.Feature(geom).set(baseProps)
                 .set('area_m2', ee.Geometry(geom).area(1));
        sessionFeatures.push(f);
        refreshSavedLayer();
        updateAnnotationsTable();
        resetDrawing();
      }
    });
  });
}

/* ═══════════════════════ ANNOTATIONS TABLE ═══════════════════════ */
var annotationsTablePanel = ui.Panel();

function updateAnnotationsTable() {
  annotationsTablePanel.clear();
  if (sessionFeatures.length === 0) {
    annotationsTablePanel.add(ui.Label('No annotations yet.'));
    return;
  }
  var fcFlat = flattenSessionFeatures().map(function(f) {
    return f.set('area_m2', ee.Geometry(f.geometry()).area(1));
  });
  annotationsTablePanel.add(
    ui.Chart.feature.byFeature(fcFlat, 'system:index',
      ['class_id','class_name','annotator','timestamp','geom_type','area_m2'])
     .setChartType('Table')
     .setOptions({allowHtml: true, page: 'enable', pageSize: 10})
  );
}

/* ═══════════════════════ DOWNLOAD ═══════════════════════ */
var downloadLink = ui.Label('');
function makeGeoJSONDownloadLink() {
  var fc = getFlatCollection();
  fc.size().evaluate(function(n) {
    if (!n || n === 0) { downloadLink.setValue('No annotations to download.'); return; }
    var url = fc.getDownloadURL({
      format: 'GeoJSON',
      filename: 'annotations_african_cities'
    });
    downloadLink.setValue('⬇️ Download (' + n + ' features)');
    downloadLink.setUrl(url);
  });
}

/* ═══════════════════════ WIDGETS ═══════════════════════ */

// Annotator name
var annotatorInput = ui.Textbox({placeholder:'Annotator name', value: annotatorName, style:{width:'160px'}});
var setAnnotatorBtn = ui.Button({label:'Set', onClick: function() {
  var v = String(annotatorInput.getValue() || '').trim();
  if (v.length) { annotatorName = v; print('Annotator: ' + annotatorName); }
}});

// Classes
var classLabels = CLASS_SCHEMA.map(function(c) { return c.id + ' — ' + c.name; });
var labelToClass = {};
CLASS_SCHEMA.forEach(function(c) { labelToClass[c.id + ' — ' + c.name] = c; });
var classDropdown = ui.Select({
  items: classLabels,
  value: classLabels[0],
  onChange: function(l) {
    currentClass = labelToClass[l];
    if (currentClass && currentClass.id !== -1) {
      annotationStatusLabel.setValue('Class selected: ' + currentClass.name + '. Click Start annotation.');
    }
  }
});
currentClass = labelToClass[classDropdown.getValue()];

// Geometry type
var geomTypeToggle = ui.Select({
  items: ['polygon','point'], value: DEFAULT_GEOM_TYPE,
  onChange: setDrawingMode
});

// Save / Undo / Clear
var saveGeomBtn = ui.Button({
  label: '💾 Save geometry',
  style: {stretch: 'horizontal'},
  onClick: saveCurrentGeometry
});
var undoLastBtn = ui.Button({
  label: '↩️ Remove last saved',
  style: {stretch: 'horizontal'},
  onClick: function() {
    if (sessionFeatures.length > 0) {
      sessionFeatures.pop();
      refreshSavedLayer();
      updateAnnotationsTable();
    }
  }
});
var clearAllBtn = ui.Button({
  label: '🧹 Clear all (session)',
  style: {stretch: 'horizontal', color: 'white', backgroundColor: '#c62828'},
  onClick: function() { sessionFeatures = []; refreshSavedLayer(); updateAnnotationsTable(); }
});

var downloadBtn = ui.Button({
  label: '⬇️ Download GeoJSON',
  style: {stretch: 'horizontal'},
  onClick: makeGeoJSONDownloadLink
});

/* ═══════════════════════ SIDE PANEL ═══════════════════════ */
var panel = ui.Panel({
  style: {width: '430px'},
  widgets: [
    ui.Label('🌍 GEE Annotation Interface – African Cities', {fontWeight:'bold', fontSize:'15px'}),

    // ── Annotator ──
    ui.Label('Annotator', {fontWeight:'bold'}),
    ui.Panel([ui.Label('Name:'), annotatorInput, setAnnotatorBtn],
             ui.Panel.Layout.flow('horizontal')),
    sep(),

    // ── Annotation area ──
    ui.Label('1) Annotation Area', {fontWeight:'bold'}),
    annotationStatusLabel,
    startAnnotationBtn,
    sep(),

    // ── Annotation ──
    ui.Label('2) Annotate', {fontWeight:'bold'}),
    ui.Panel([ui.Label('Class:'),    classDropdown],  ui.Panel.Layout.flow('horizontal')),
    ui.Panel([ui.Label('Geometry:'), geomTypeToggle], ui.Panel.Layout.flow('horizontal')),
    saveGeomBtn, undoLastBtn, clearAllBtn,
    sep(),

    // ── Table ──
    ui.Label('3) Saved Annotations', {fontWeight:'bold'}),
    annotationsTablePanel,
    sep(),

    // ── Export ──
    ui.Label('4) Export', {fontWeight:'bold'}),
    downloadBtn,
    downloadLink,

    sep(),
    ui.Label(
      'Tips: Click Start annotation once, then draw only inside the uploaded polygons and save. ' +
      'The export contains all saved annotations from the current session.',
      {color:'#555', fontSize:'11px'}
    )
  ]
});
ui.root.insert(0, panel);

/* ═══════════════════════ INIT ═══════════════════════ */
setDrawingMode(DEFAULT_GEOM_TYPE);
updateAnnotationsTable();
