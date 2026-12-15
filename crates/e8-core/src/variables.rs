//! Variables and hooks, as Emacs has them: each variable is documented and
//! has a global value, and a buffer can have its own value. A hook is a
//! named list of functions that the editor runs at a particular moment.

use std::fmt;
use std::rc::Rc;

use crate::buffer::Buffer;
use crate::editor::Editor;
use crate::error::Result;

/// A variable's value. These are the values scripts can hold too.
#[derive(Clone, Debug, PartialEq)]
pub enum Value {
    Null,
    Bool(bool),
    Number(f64),
    Str(String),
    List(Vec<Value>),
    /// A function, as Emacs's variables, hooks and text properties can hold
    /// one: a lambda as well as a symbol naming one.
    Function(Function),
    /// A buffer, by the id it keeps when renamed, as Emacs's buffer objects.
    Buffer(u64),
    /// A string with text properties, as Emacs's propertized strings.
    Text(crate::properties::Text),
    /// A symbol, by its name, as Emacs's: a name as data rather than text,
    /// such as `space` or the keyword `:width` in a display spec.
    Symbol(String),
    /// A keymap, as Emacs's keymaps are values.
    Keymap(crate::keymap::KeymapId),
    /// A char-table, by its id, as Emacs's char-tables are values.
    CharTable(crate::chartab::CharTableId),
    /// A tree-sitter parser or node, as Emacs's treesit objects.
    Treesit(crate::treesitfns::TsObject),
    /// A marker, by its id, as Emacs's markers are values a variable such
    /// as `overlay-arrow-position` can hold.
    Marker(u64),
    /// A window, by its id, live or deleted, as Emacs's window objects.
    Window(u64),
    /// A terminal, by its number, as Emacs's terminal objects (ADR 0077).
    Terminal(u64),
    /// A frame, by its id, live or deleted, as Emacs's frame objects.
    Frame(u64),
    /// A process, by its id, listed or gone, as Emacs's process objects
    /// (ADR 0070).
    Process(u64),
    /// An SQLite database or set, by its id, as Emacs's sqlite objects (ADR 0087).
    Sqlite(u64),
    /// An xwidget or its view, as Emacs's (ADR 0089).
    Xwidget(crate::xwidget::XwObject),
    /// A font spec, entity or object, as Emacs's font vectors.
    Font(Box<crate::font::Font>),
    /// A script's own object, such as an org-roam node, which the editor
    /// holds without looking inside and gives back as itself, as Lisp passes
    /// a record through advice and variables.
    Object(ScriptObject),
}

impl Value {
    /// Whether the value counts as true: anything but null and false, as
    /// anything but nil counts as true in Emacs.
    pub fn is_true(&self) -> bool {
        !matches!(self, Value::Null | Value::Bool(false))
    }

    /// Whether the value is Lisp's nil: null, false or the empty list,
    /// which [`Value::is_true`] counts as true.
    pub fn is_nil(&self) -> bool {
        matches!(self, Value::Null | Value::Bool(false)) || matches!(self, Value::List(l) if l.is_empty())
    }

    pub fn as_number(&self) -> Option<f64> {
        match self {
            Value::Number(n) => Some(*n),
            _ => None,
        }
    }

    /// The value's text: a string's, or a propertized string's without its properties.
    pub fn as_str(&self) -> Option<&str> {
        match self {
            Value::Str(s) => Some(s),
            Value::Text(t) => Some(&t.string),
            Value::Symbol(name) => Some(name),
            _ => None,
        }
    }
}

/// What a function value runs: called with values, it returns one.
type Run = Rc<dyn Fn(&mut Editor, &[Value]) -> Result<Value>>;

/// A function held as a value: called with values, it returns one. Two
/// are the same only if they are one function, as `eq` compares them.
#[derive(Clone)]
pub struct Function {
    id: u64,
    name: Option<String>,
    run: Run,
    /// What the function was made from, such as a script's own function,
    /// so it can be given back as itself.
    origin: Option<Rc<dyn std::any::Any>>,
}

impl Function {
    /// A function from Rust code, or from a script's function. `name` is
    /// what help shows for it, as a symbol's name; lambdas have none.
    pub fn new(name: Option<&str>, run: impl Fn(&mut Editor, &[Value]) -> Result<Value> + 'static) -> Function {
        static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
        Function {
            id: NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed),
            name: name.map(str::to_string),
            run: Rc::new(run),
            origin: None,
        }
    }

    /// A function held by its name, as a symbol on a hook is: it calls
    /// whatever function the name has when it runs, and every one made for
    /// the same name is the same function, so `remove-hook` with the name
    /// takes off what `add-hook` or a hook's value put there.
    pub fn by_name(name: &str) -> Function {
        thread_local! {
            static IDS: std::cell::RefCell<std::collections::HashMap<String, u64>> = Default::default();
        }
        let call = Value::Str(name.to_string());
        let function = Function::new(Some(name), move |ed, args| ed.funcall(&call, args));
        let id = IDS.with(|ids| *ids.borrow_mut().entry(name.to_string()).or_insert(function.id));
        function.with_id(id)
    }

    /// Gives the function a name, as defun gives a symbol's function one.
    pub fn with_name(mut self, name: &str) -> Function {
        self.name = Some(name.to_string());
        self
    }

    /// Notes what the function was made from, for [`Function::origin`].
    pub fn with_origin(mut self, origin: Rc<dyn std::any::Any>) -> Function {
        self.origin = Some(origin);
        self
    }

    /// Gives the function the identity of one made before from the same
    /// thing, as a script function seen a second time.
    pub fn with_id(mut self, id: u64) -> Function {
        self.id = id;
        self
    }

    pub fn origin(&self) -> Option<&dyn std::any::Any> {
        self.origin.as_deref()
    }

    /// The identity a function keeps however it is passed around.
    pub fn id(&self) -> u64 {
        self.id
    }

    pub fn name(&self) -> Option<&str> {
        self.name.as_deref()
    }

    /// Calls the function, as `funcall`.
    pub fn call(&self, ed: &mut Editor, args: &[Value]) -> Result<Value> {
        (self.run)(ed, args)
    }
}

impl PartialEq for Function {
    fn eq(&self, other: &Function) -> bool {
        self.id == other.id
    }
}

impl fmt::Debug for Function {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match &self.name {
            Some(name) => write!(f, "#<function {name}>"),
            None => f.write_str("#<function>"),
        }
    }
}

/// A script's object held as a value. Two are the same only if they are
/// one object, as `eq` compares them.
#[derive(Clone)]
pub struct ScriptObject {
    id: u64,
    origin: Rc<dyn std::any::Any>,
}

impl ScriptObject {
    /// An object the script engine keeps in `origin`, by the identity `id`
    /// it gave it.
    pub fn new(id: u64, origin: Rc<dyn std::any::Any>) -> ScriptObject {
        ScriptObject { id, origin }
    }

    /// What the engine keeps, to give the object back as itself.
    pub fn origin(&self) -> &dyn std::any::Any {
        &*self.origin
    }

    pub fn id(&self) -> u64 {
        self.id
    }
}

impl PartialEq for ScriptObject {
    fn eq(&self, other: &ScriptObject) -> bool {
        self.id == other.id
    }
}

impl fmt::Debug for ScriptObject {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "#<object {}>", self.id)
    }
}

impl fmt::Display for Value {
    /// As a script would write it: `null`, `true`, `8`, `"text"`, `["a", 1]`.
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Value::Null => f.write_str("null"),
            Value::Bool(b) => write!(f, "{b}"),
            Value::Number(n) if n.fract() == 0.0 && n.abs() < 1e15 => write!(f, "{}", *n as i64),
            Value::Number(n) => write!(f, "{n}"),
            Value::Str(s) => write!(f, "{s:?}"),
            Value::List(items) => {
                f.write_str("[")?;
                for (i, item) in items.iter().enumerate() {
                    if i > 0 {
                        f.write_str(", ")?;
                    }
                    write!(f, "{item}")?;
                }
                f.write_str("]")
            }
            Value::Function(function) => write!(f, "{function:?}"),
            Value::Buffer(id) => write!(f, "#<buffer {id}>"),
            Value::Text(t) => write!(f, "{:?}", t.string),
            Value::Symbol(name) => f.write_str(name),
            Value::Keymap(id) => write!(f, "#<keymap {id}>"),
            Value::CharTable(id) => write!(f, "#<char-table {id}>"),
            Value::Treesit(crate::treesitfns::TsObject::Parser { parser, .. }) => write!(f, "#<treesit-parser {parser}>"),
            Value::Treesit(crate::treesitfns::TsObject::Node(_)) => write!(f, "#<treesit-node>"),
            Value::Treesit(crate::treesitfns::TsObject::Query(_)) => write!(f, "#<treesit-compiled-query>"),
            Value::Marker(id) => write!(f, "#<marker {id}>"),
            Value::Window(id) => write!(f, "#<window {id}>"),
            Value::Terminal(id) => write!(f, "#<terminal {id}>"),
            Value::Frame(id) => write!(f, "#<frame F{}>", id.saturating_sub(crate::window::FIRST_FRAME) + 1),
            Value::Process(id) => write!(f, "#<process {id}>"),
            Value::Sqlite(id) => write!(f, "#<sqlite {id}>"),
            Value::Xwidget(crate::xwidget::XwObject::Widget(id)) => write!(f, "#<xwidget {id}>"),
            Value::Xwidget(crate::xwidget::XwObject::View(id)) => write!(f, "#<xwidget-view {id}>"),
            Value::Font(font) => write!(f, "#<{} {}>", font.kind.name(), font.xlfd_name(true)),
            Value::Object(object) => write!(f, "{object:?}"),
        }
    }
}

impl From<bool> for Value {
    fn from(b: bool) -> Value {
        Value::Bool(b)
    }
}

impl From<f64> for Value {
    fn from(n: f64) -> Value {
        Value::Number(n)
    }
}

impl From<&str> for Value {
    fn from(s: &str) -> Value {
        Value::Str(s.to_string())
    }
}

/// A documented variable.
#[derive(Clone, Debug)]
pub struct Variable {
    pub name: String,
    pub doc: String,
    /// The global value, which buffers without their own value see.
    pub default: Value,
    /// Whether setting it always gives the current buffer its own value,
    /// as with Emacs's `defvar-local`.
    pub local: bool,
    /// Whether it is a hook, whose value is its functions.
    pub hook: bool,
    /// Whether a buffer keeps its own value when its major mode changes, as
    /// Emacs's `permanent-local` property says.
    pub permanent: bool,
    /// Where it was defined, such as a script file. `None` for built-in variables.
    pub source: Option<String>,
}

impl Variable {
    pub fn new(name: &str, doc: &str, default: impl Into<Value>) -> Variable {
        Variable {
            name: name.to_string(),
            doc: doc.to_string(),
            default: default.into(),
            local: false,
            hook: false,
            permanent: false,
            source: None,
        }
    }

    /// Makes buffers keep their own values when their major mode changes.
    pub fn permanent(mut self) -> Variable {
        self.permanent = true;
        self
    }

    /// Makes the variable automatically buffer-local.
    pub fn local(mut self) -> Variable {
        self.local = true;
        self
    }
}

/// A hook function, called with the hook's arguments, if it has any.
pub type HookFn = Rc<dyn Fn(&mut Editor, &[Value]) -> Result<()>>;

/// One element of a hook's value: a function, at a depth, or in a
/// buffer's local value, `t`, where the global functions run.
#[derive(Clone)]
pub(crate) struct HookEntry {
    id: u64,
    /// The function, or `None` for `t`.
    run: Option<Function>,
    /// Where it runs among the others, as add-hook's DEPTH: lower first.
    depth: f64,
}

impl Editor {
    /// Defines a variable, as Emacs's `defvar` does: if it already has a
    /// value, that value is kept, and only the documentation changes.
    pub fn define_variable(&mut self, var: Variable) {
        match self.symbol_mut(&var.name).variable.as_mut() {
            Some(existing) => {
                existing.doc = var.doc;
                existing.local = var.local;
                existing.hook |= var.hook;
                if var.source.is_some() {
                    existing.source = var.source;
                }
            }
            None => {
                let name = var.name.clone();
                self.symbol_mut(&name).variable = Some(var);
            }
        }
    }

    pub fn variable_definition(&self, name: &str) -> Option<&Variable> {
        self.var(name)
    }

    /// All variables, hooks included, sorted by name.
    pub fn variables(&self) -> impl Iterator<Item = &Variable> {
        let mut all: Vec<&Variable> = self.symbols.values().filter_map(|s| s.variable.as_ref()).collect();
        all.sort_by(|a, b| a.name.cmp(&b.name));
        all.into_iter()
    }

    /// A variable's value in the current buffer: the buffer's own value if
    /// it has one, otherwise the global value. A hook's value is the names
    /// of its functions.
    pub fn variable(&self, name: &str) -> Option<Value> {
        self.variable_in(self.buffer(), name)
    }

    /// The variable a name stands for, past any `defvaralias` aliases, as
    /// `indirect-variable` follows them.
    pub fn base_variable<'a>(&self, name: &'a str) -> std::borrow::Cow<'a, str> {
        // No copy for a name that is no alias, as most are, since hooks run on every change ask.
        if !self.variable_aliases.contains_key(name) {
            return std::borrow::Cow::Borrowed(name);
        }
        let mut current = name.to_string();
        for _ in 0..64 {
            match self.variable_aliases.get(&current) {
                Some(next) => current = next.clone(),
                None => break,
            }
        }
        std::borrow::Cow::Owned(current)
    }

    /// Makes a name stand for another variable, as `defvaralias`: if the
    /// new name had a value and the variable has none, it takes it.
    pub fn defvaralias(&mut self, new: &str, base: &str) -> Result<()> {
        if self.base_variable(base) == new {
            return Err(crate::error::Error::signal("cyclic-variable-indirection", format!("Symbol's chain of variable indirections contains a loop: {base}"), vec![Value::Symbol(base.to_string())]));
        }
        let had = self.var(new).map(|v| v.default.clone());
        self.notify_watchers(new, &Value::Symbol(base.to_string()), "defvaralias", Value::Null);
        if let Some(value) = had
            && self.var(&self.base_variable(base)).is_none()
        {
            let base = self.base_variable(base).into_owned();
            self.set_default(&base, value);
        }
        self.variable_aliases.insert(new.to_string(), base.to_string());
        Ok(())
    }

    /// Calls a variable's watchers before it changes, as Emacs's
    /// notify_variable_watchers: with its name, the new value, the
    /// operation (`set`, `makunbound`, `defvaralias`) and the buffer whose
    /// own value changes, if one does. Watchers' own changes call none.
    pub(crate) fn notify_watchers(&mut self, name: &str, value: &Value, operation: &str, place: Value) {
        if self.variable_watchers.is_empty() || self.notifying_watchers {
            return;
        }
        let base = self.base_variable(name).into_owned();
        let Some(watchers) = self.variable_watchers.get(&base).cloned() else { return };
        self.notifying_watchers = true;
        for watcher in watchers {
            let args = [Value::Symbol(base.clone()), value.clone(), Value::Symbol(operation.to_string()), place.clone()];
            if let Err(e) = self.funcall(&watcher, &args) {
                self.log_message(&format!("Error in variable watcher for {base}: {}", e.message()), true);
            }
        }
        self.notifying_watchers = false;
    }

    /// The functions called before a variable changes, to add to.
    pub fn variable_watchers_mut(&mut self, name: &str) -> &mut Vec<Value> {
        self.variable_watchers.entry(name.to_string()).or_default()
    }

    /// The functions called before a variable changes.
    pub fn variable_watchers(&self, name: &str) -> Vec<Value> {
        self.variable_watchers.get(name).cloned().unwrap_or_default()
    }

    /// Stops calling a function before a variable changes. A variable
    /// left with none is forgotten, so variables with no watchers at all
    /// cost nothing to set again.
    pub fn remove_variable_watcher(&mut self, name: &str, watcher: &Value) {
        if let Some(list) = self.variable_watchers.get_mut(name) {
            list.retain(|w| w != watcher);
            if list.is_empty() {
                self.variable_watchers.remove(name);
            }
        }
    }

    /// Makes a variable buffer-local in every buffer that sets it, as
    /// `make-variable-buffer-local`, defining it as nil if it has no value.
    pub fn make_variable_buffer_local(&mut self, name: &str) {
        let name = self.base_variable(name).into_owned();
        if self.var(&name).is_none() {
            self.symbol_mut(&name).variable = Some(Variable::new(&name, "", Value::Null));
        }
        if let Some(var) = self.symbol_mut(&name).variable.as_mut() {
            var.local = true;
        }
    }

    /// Makes a variable unbound, as `makunbound`: the current buffer's own
    /// value if it has one, else its global value.
    pub fn makunbound(&mut self, name: &str) {
        let name = self.base_variable(name).into_owned();
        self.notify_watchers(&name, &Value::Null, "makunbound", Value::Null);
        if self.buffer_mut().locals.remove(&name).is_some() {
            return;
        }
        if let Some(symbol) = self.symbols.get_mut(&name) {
            symbol.variable = None;
        }
    }

    /// A variable's value as a given buffer sees it.
    pub fn variable_in(&self, b: &Buffer, name: &str) -> Option<Value> {
        let name = &*self.base_variable(name);
        // The undo history, which the buffer keeps itself, as Emacs's BVAR.
        if name == "buffer-undo-list" {
            return Some(b.undo_list().unwrap_or(Value::Bool(true)));
        }
        // Whether the buffer is read-only, which it keeps itself too.
        if name == "buffer-read-only" {
            return Some(Value::Bool(b.read_only));
        }
        if let Some(value) = b.locals.get(name) {
            return Some(value.clone());
        }
        let var = self.var(name)?;
        if var.hook {
            return Some(Value::List(self.hook_value_in(b, name)));
        }
        Some(var.default.clone())
    }

    /// A number variable in a buffer, or `default` if it is unset or not a number.
    pub fn number_in(&self, b: &Buffer, name: &str, default: f64) -> f64 {
        self.variable_in(b, name).and_then(|v| v.as_number()).unwrap_or(default)
    }

    /// Sets a variable as Emacs's `setq` does: the current buffer's own value
    /// if it has one or the variable is automatically buffer-local,
    /// otherwise the global value. Setting an unknown variable defines it.
    pub fn set_variable(&mut self, name: &str, value: Value) {
        let resolved;
        let name = if self.variable_aliases.is_empty() { name } else { resolved = self.base_variable(name).into_owned(); &resolved };
        if !self.variable_watchers.is_empty() {
            let local = self.var(name).is_some_and(|v| v.local) || self.buffer().locals.contains_key(name);
            let place = if local { Value::Buffer(self.buffer().id()) } else { Value::Null };
            self.notify_watchers(name, &value, "set", place);
        }
        if name == "buffer-undo-list" {
            self.buffer_mut().set_undo_list(&value);
            return;
        }
        if name == "buffer-read-only" {
            self.buffer_mut().read_only = value.is_true();
            return;
        }
        if self.var(name).is_some_and(|v| v.hook) {
            // A hook's value is its functions: setting it replaces them, the
            // buffer's own if it has them.
            let entries = self.hook_entries(&value);
            match self.buffer_mut().local_hooks.get_mut(name) {
                Some(list) => *list = entries,
                None => self.symbol_mut(name).hook = entries.into_iter().filter(|e| e.run.is_some()).collect(),
            }
            return;
        }
        let local = self.var(name).is_some_and(|v| v.local);
        let b = self.buffer_mut();
        if local || b.locals.contains_key(name) {
            b.locals.insert(name.to_string(), value);
        } else {
            self.set_default_quietly(name, value);
        }
    }

    /// Sets the global value, which buffers without their own value see.
    pub fn set_default(&mut self, name: &str, value: Value) {
        let resolved;
        let name = if self.variable_aliases.is_empty() { name } else { resolved = self.base_variable(name).into_owned(); &resolved };
        self.notify_watchers(name, &value, "set", Value::Null);
        self.set_default_quietly(name, value);
    }

    /// Sets the global value without calling watchers, as set_variable does once it has.
    fn set_default_quietly(&mut self, name: &str, value: Value) {
        if name == "inhibit-quit" {
            self.quitting.set_inhibit(value.is_true());
        }
        if self.var(name).is_some_and(|v| v.hook) {
            let entries = self.hook_entries(&value).into_iter().filter(|e| e.run.is_some()).collect();
            self.symbol_mut(name).hook = entries;
            return;
        }
        let symbol = self.symbol_mut(name);
        match symbol.variable.as_mut() {
            Some(var) => var.default = value,
            None => symbol.variable = Some(Variable::new(name, "", value)),
        }
    }

    pub fn default_value(&self, name: &str) -> Option<Value> {
        let name = &*self.base_variable(name);
        let var = self.var(name)?;
        if var.hook {
            // A hook's global functions.
            let list = self.global_hook(name).iter();
            return Some(Value::List(list.filter_map(|e| e.run.clone().map(Value::Function)).collect()));
        }
        Some(var.default.clone())
    }

    /// Gives the current buffer its own value of a variable, starting from
    /// the value it sees now, as Emacs's `make-local-variable` does.
    pub fn make_local_variable(&mut self, name: &str) {
        let resolved;
        let name = if self.variable_aliases.is_empty() { name } else { resolved = self.base_variable(name).into_owned(); &resolved };
        // The buffer keeps these itself, its own in every buffer already.
        if name == "buffer-undo-list" || name == "buffer-read-only" {
            return;
        }
        let value = self.variable(name).unwrap_or(Value::Null);
        self.buffer_mut().locals.entry(name.to_string()).or_insert(value);
    }

    /// Removes the current buffer's own value, so it sees the global one again.
    pub fn kill_local_variable(&mut self, name: &str) {
        let resolved;
        let name = if self.variable_aliases.is_empty() { name } else { resolved = self.base_variable(name).into_owned(); &resolved };
        if self.buffer().locals.contains_key(name) {
            let place = Value::Buffer(self.buffer().id());
            self.notify_watchers(name, &Value::Null, "makunbound", place);
        }
        self.buffer_mut().locals.remove(name);
    }

    pub fn is_local_variable(&self, name: &str) -> bool {
        let name = &*self.base_variable(name);
        // A hook is local when the buffer has its own functions for it;
        // each buffer has its own undo history.
        name == "buffer-undo-list"
            || name == "buffer-read-only"
            || self.buffer().locals.contains_key(name) || self.buffer().local_hooks.contains_key(name)
    }

    /// Removes all of the current buffer's own values, local hooks and
    /// local keymap, as a new major mode does first, but for permanent
    /// ones. Runs
    /// `change-major-mode-hook` beforehand, as Emacs does.
    pub fn kill_all_local_variables(&mut self) -> Result<()> {
        let result = self.run_hooks("change-major-mode-hook");
        // Permanent: defined so, or with a permanent-local property, as Lisp puts one.
        let permanent: Vec<String> = self
            .buffer()
            .locals
            .keys()
            .filter(|name| self.var(name).is_some_and(|v| v.permanent) || self.get(name, "permanent-local").is_some_and(|v| v.is_true()))
            .cloned()
            .collect();
        // Each watched value dropped is unbound for its watchers, as Emacs's
        // reset_buffer_local_variables tells them.
        if !self.variable_watchers.is_empty() {
            let watched: Vec<String> =
                self.buffer().locals.keys().filter(|name| !permanent.contains(name) && self.variable_watchers.contains_key(*name)).cloned().collect();
            let place = Value::Buffer(self.buffer().id());
            for name in watched {
                self.notify_watchers(&name, &Value::Null, "makunbound", place.clone());
            }
        }
        let b = self.buffer_mut();
        b.locals.retain(|name, _| permanent.contains(name));
        b.forget_shift_selection();
        b.local_hooks.clear();
        b.syntax_propertized = 0;
        b.local_map.clear();
        b.syntax_table = crate::syntax_table::STANDARD.to_string();
        b.parsers.clear();
        b.fontified.clear();
        result
    }

    // Hooks

    /// Defines a hook: a documented variable whose value is its functions.
    pub fn define_hook(&mut self, name: &str, doc: &str) {
        let mut var = Variable::new(name, doc, Value::List(Vec::new()));
        var.hook = true;
        self.define_variable(var);
    }

    /// Adds a function to a hook, first in line, as Emacs's `add-hook` adds.
    /// With `local`, only for the current buffer. Returns an id for
    /// [`Editor::remove_hook`].
    pub fn add_hook(&mut self, hook: &str, name: &str, run: HookFn, local: bool) -> u64 {
        let function = Function::new(Some(name), move |ed, args| run(ed, args).map(|()| Value::Null));
        self.add_hook_function(hook, function, 0.0, local)
    }

    /// Adds a function to a hook at a depth, as Emacs's `add-hook` with
    /// DEPTH: lower depths run first, a new function goes before those of
    /// its depth if that is 0 or less and after them otherwise, and
    /// `append` is depth 90. A function already there stays where it is.
    /// A buffer's local value starts as `t`, where the global functions
    /// run. Returns an id for [`Editor::remove_hook`].
    pub fn add_hook_function(&mut self, hook: &str, function: Function, depth: f64, local: bool) -> u64 {
        // The variable an alias stands for, as add-hook sets the symbol's value through it.
        let hook = &self.base_variable(hook).into_owned();
        self.next_hook_id += 1;
        let id = self.next_hook_id;
        let list = if local {
            let list = self.buffer_mut().local_hooks.entry(hook.to_string()).or_default();
            if list.is_empty() {
                list.push(HookEntry { id: 0, run: None, depth: 0.0 });
            }
            list
        } else {
            &mut self.symbol_mut(hook).hook
        };
        if let Some(existing) = list.iter().find(|e| e.run.as_ref() == Some(&function)) {
            return existing.id;
        }
        let at = if depth <= 0.0 { list.iter().position(|e| e.depth >= depth) } else { list.iter().position(|e| e.depth > depth) };
        list.insert(at.unwrap_or(list.len()), HookEntry { id, run: Some(function), depth });
        id
    }

    /// A hook's entries from a value set to it: its functions, and names of
    /// functions, in order, and true for `t`.
    fn hook_entries(&mut self, value: &Value) -> Vec<HookEntry> {
        let items = match value {
            Value::List(items) => items.clone(),
            Value::Null | Value::Bool(false) => Vec::new(),
            one => vec![one.clone()],
        };
        let mut entries = Vec::new();
        for item in items {
            let run = match item {
                Value::Bool(true) => None,
                Value::Function(f) => Some(f),
                other => match other.as_str() {
                    Some(name) => Some(Function::by_name(name)),
                    None => continue,
                },
            };
            self.next_hook_id += 1;
            entries.push(HookEntry { id: self.next_hook_id, run, depth: 0.0 });
        }
        entries
    }

    /// Takes a function off a hook, as Emacs's `remove-hook`.
    pub fn remove_hook_function(&mut self, hook: &str, function: &Function, local: bool) {
        let hook = &self.base_variable(hook).into_owned();
        let list = if local { self.buffer_mut().local_hooks.get_mut(hook) } else { self.symbols.get_mut(hook).map(|s| &mut s.hook) };
        if let Some(list) = list {
            list.retain(|e| e.run.as_ref() != Some(function));
        }
        // A local value with no functions left goes, as remove-hook kills it.
        if local && self.buffer().local_hooks.get(hook).is_some_and(|l| l.iter().all(|e| e.run.is_none())) {
            self.buffer_mut().local_hooks.remove(hook);
        }
    }

    /// Whether the function added with `id` is still on a hook: a buffer's
    /// local hooks go when its major mode changes, and the minibuffer's
    /// when a prompt opens.
    pub fn hook_contains(&self, hook: &str, id: u64, local: bool) -> bool {
        let hook: &str = &self.base_variable(hook);
        let list = if local { self.buffer().local_hooks.get(hook).map(Vec::as_slice) } else { Some(self.global_hook(hook)) };
        list.is_some_and(|list| list.iter().any(|entry| entry.id == id))
    }

    pub fn remove_hook(&mut self, hook: &str, id: u64, local: bool) {
        let hook = &self.base_variable(hook).into_owned();
        let list = if local {
            self.buffer_mut().local_hooks.get_mut(hook)
        } else {
            self.symbols.get_mut(hook).map(|s| &mut s.hook)
        };
        if let Some(list) = list {
            list.retain(|entry| entry.id != id || entry.run.is_none());
        }
    }

    /// The functions a hook runs for a buffer, in order: its local value's,
    /// with the global ones where its `t` is, or else the global ones.
    pub(crate) fn hook_functions_in(&self, b: &Buffer, hook: &str) -> Vec<Function> {
        // Through an alias, as run-hooks takes the symbol's value.
        let hook: &str = &self.base_variable(hook);
        let global = || self.global_hook(hook).iter().filter_map(|e| e.run.clone());
        match b.local_hooks.get(hook) {
            Some(local) => local
                .iter()
                .flat_map(|e| match &e.run {
                    Some(f) => vec![f.clone()],
                    None => global().collect(),
                })
                .collect(),
            None => global().collect(),
        }
    }

    /// Runs `delayed-warnings-hook` if `delayed-warnings-list` holds any,
    /// as Emacs's command loop does when it starts and after each command:
    /// the warnings made before startup ended are shown then.
    pub fn run_delayed_warnings(&mut self) {
        let waiting = match self.variable("delayed-warnings-list") {
            Some(Value::List(list)) => !list.is_empty(),
            Some(v) => v.is_true(),
            None => false,
        };
        if waiting && let Err(e) = self.run_hooks("delayed-warnings-hook") {
            self.message(format!("Error in delayed-warnings-hook: {e}"));
        }
    }

    /// Runs a hook's functions: the current buffer's own first, then the
    /// global ones. The first error stops it.
    pub fn run_hooks(&mut self, hook: &str) -> Result<()> {
        self.run_hook_with_args(hook, &[])
    }

    /// Runs a hook's functions as Emacs's `safe_run_hooks` does, with
    /// `inhibit-quit` bound: an error in one is said, as "Error in HOOK
    /// (FUNCTION): ERROR", and the rest still run.
    pub fn safe_run_hooks(&mut self, hook: &str) {
        let binding = self.specbind("inhibit-quit", Value::Bool(true));
        for f in self.hook_functions_in(self.buffer(), hook) {
            if let Err(e) = f.call(self, &[]) {
                // A function by its name, as Emacs prints a symbol.
                let function = match f.name() {
                    Some(name) => name.to_string(),
                    None => crate::lread::prin1_to_string(&Value::Function(f.clone()), false),
                };
                // The error as Emacs prints it: its symbol and data, or its message.
                let mut error = vec![Value::Symbol(e.symbol().to_string())];
                if e.data().is_empty() {
                    error.push(Value::Str(e.message().to_string()));
                } else {
                    error.extend(e.data().iter().cloned());
                }
                let error = crate::lread::prin1_to_string(&Value::List(error), false);
                self.message(format!("Error in {hook} ({function}): {error}"));
            }
        }
        self.unbind(binding);
    }

    /// Whether a hook has any functions for the current buffer.
    pub(crate) fn hook_has_functions(&self, hook: &str) -> bool {
        let hook: &str = &self.base_variable(hook);
        let any = |l: &[HookEntry]| l.iter().any(|e| e.run.is_some());
        self.buffer().local_hooks.get(hook).is_some_and(|l| any(l)) || any(self.global_hook(hook))
    }

    /// Runs a hook's functions with arguments, as Emacs's `run-hook-with-args`.
    pub fn run_hook_with_args(&mut self, hook: &str, args: &[Value]) -> Result<()> {
        for f in self.hook_functions_in(self.buffer(), hook) {
            f.call(self, args)?;
        }
        Ok(())
    }

    /// Runs a hook's functions until one returns something other than null
    /// or false, and returns that, as Emacs's `run-hook-with-args-until-success`.
    pub fn run_hook_with_args_until_success(&mut self, hook: &str, args: &[Value]) -> Result<Value> {
        for f in self.hook_functions_in(self.buffer(), hook) {
            let value = f.call(self, args)?;
            if value.is_true() {
                return Ok(value);
            }
        }
        Ok(Value::Null)
    }

    /// Runs a hook's functions until one returns null or false, as Emacs's
    /// `run-hook-with-args-until-failure`; true if none did.
    pub fn run_hook_with_args_until_failure(&mut self, hook: &str, args: &[Value]) -> Result<bool> {
        for f in self.hook_functions_in(self.buffer(), hook) {
            if !f.call(self, args)?.is_true() {
                return Ok(false);
            }
        }
        Ok(true)
    }

    /// The functions a hook runs in the current buffer, in order: its own,
    /// with the global ones where its local value has `t`, else the global
    /// ones; a hook set as a plain variable gives its value's.
    pub fn hook_functions(&self, hook: &str) -> Vec<Value> {
        let hook: &str = &self.base_variable(hook);
        let global: Vec<Value> = self.global_hook(hook).iter().filter_map(|e| e.run.clone().map(Value::Function)).collect();
        let entries = match self.buffer().local_hooks.get(hook) {
            Some(local) => local.iter().flat_map(|e| match &e.run {
                Some(f) => vec![Value::Function(f.clone())],
                None => global.clone(),
            }).collect(),
            None => global,
        };
        if !entries.is_empty() || self.var(hook).is_some_and(|v| v.hook) {
            return entries;
        }
        match self.variable(hook) {
            Some(Value::List(items)) => items,
            Some(v) if !v.is_nil() => vec![v],
            _ => Vec::new(),
        }
    }

    /// A hook's value for a buffer, as Emacs shows it: its local value's
    /// functions with `t`, here true, for the global ones, or the global value.
    fn hook_value_in(&self, b: &Buffer, hook: &str) -> Vec<Value> {
        let hook: &str = &self.base_variable(hook);
        let list = b.local_hooks.get(hook).map_or(self.global_hook(hook), Vec::as_slice);
        list.iter().map(|e| e.run.clone().map_or(Value::Bool(true), Value::Function)).collect()
    }
}

/// The variables and hooks the core itself uses.
pub(crate) fn install(ed: &mut Editor) {
    for var in [
        Variable::new(
            "major-mode",
            "The current buffer's major mode, as the name of the command that turns it on.",
            "fundamental-mode",
        )
        .local(),
        Variable::new("mode-name", "The current buffer's major mode as the mode line shows it.", "Fundamental")
            .local(),
        // What the Mac's Option and Command keys are in the window, as
        // nsterm.m's variables: meta or control, or none to leave the key
        // to the system, so Option types what the keyboard layout gives
        // (Option-8 is [ on a Swedish one). E8's keys have no super, hyper
        // or alt, so those leave Option to the system as none does, and
        // Command to the system's shortcuts (Cmd-C, Cmd-V, Cmd-Q).
        Variable::new(
            "ns-alternate-modifier",
            "What the left Option key is on a Mac: meta, control, or none to type what the keyboard layout gives, as with Option-8 for [ on a Swedish keyboard.",
            Value::Symbol("meta".into()),
        ),
        Variable::new(
            "ns-right-alternate-modifier",
            "What the right Option key is on a Mac: left for what ns-alternate-modifier says, or meta, control or none.",
            Value::Symbol("left".into()),
        ),
        Variable::new(
            "ns-command-modifier",
            "What the left Command key is on a Mac: super to leave it to the system's shortcuts (Cmd-C copies, Cmd-V pastes), or meta or control.",
            Value::Symbol("super".into()),
        ),
        Variable::new(
            "ns-right-command-modifier",
            "What the right Command key is on a Mac: left for what ns-command-modifier says, or super, meta or control.",
            Value::Symbol("left".into()),
        ),
        Variable::new(
            "use-short-answers",
            "Whether questions asked with yes-or-no-p take y or n instead of yes or no and RET.",
            false,
        ),
        Variable::new(
            "buffer-display-table",
            "This buffer's display table, a char-table of subtype display-table, or nil. Its extra slot 4, selective-display, holds the string hidden text with an ellipsis shows as in place of ..., as Org's org-ellipsis sets.",
            Value::Null,
        )
        .local(),
        Variable::new(
            "standard-display-table",
            "The display table of buffers without one of their own, or nil.",
            Value::Null,
        ),
        Variable::new(
            "find-word-boundary-function-table",
            "A char-table of functions that find where words end, for the word commands: a word whose first character, or last going back, has one ends where it says, called with the position and the limit. Subword mode sets it.",
            Value::Null,
        ),
        Variable::new(
            "shift-select-mode",
            "Whether a movement with Shift starts a region, or extends one Shift started, as Emacs's shift-select-mode.",
            true,
        ),
        Variable::new("tab-width", "How many columns apart tab stops are, for showing tab characters.", 8.0)
            .local(),
        Variable::new(
            "indent-tabs-mode",
            "Whether indenting uses tabs as well as spaces, a tab for every tab-width columns.",
            true,
        )
        .local(),
        Variable::new(
            "kill-ring-max",
            "How many kills the kill ring keeps: past that, the oldest goes.",
            120.0,
        ),
        Variable::new(
            "delete-active-region",
            "Whether DEL and <delete> delete the active region rather than one character.\n\nIf the value is \"kill\", they kill the region instead, so it can be yanked back.",
            true,
        ),
        Variable::new(
            "file-name-handler-alist",
            "Functions that handle file names of their own, as [regexp, handler] pairs: a file primitive on a name the regexp matches calls the handler with the operation's name and its arguments instead, as TRAMP's remote names are handled.\n\n\
             Of several that match, the one matching furthest along the name is called.",
            Value::Null,
        ),
        Variable::new(
            "inhibit-file-name-handlers",
            "Handlers not to call for inhibit-file-name-operation, as a handler binds them to do the real operation in turn.",
            Value::Null,
        ),
        Variable::new("inhibit-file-name-operation", "The operation inhibit-file-name-handlers applies to.", Value::Null),
        Variable::new(
            "create-lockfiles",
            "Whether editing a file makes a lock file beside it, .#name, so another Emacs or E8 editing it is warned.",
            true,
        ),
        Variable::new(
            "temporary-file-directory",
            "Where temporary files are made.",
            Value::Str(format!("{}/", crate::clock::temp_dir().display().to_string().trim_end_matches('/'))),
        ),
        Variable::new(
            "case-symbols-as-words",
            "Whether the case commands take symbol constituents as part of words, as well as word constituents, so capitalizing foo_bar gives Foo_bar.",
            false,
        )
        .local(),
        Variable::new(
            "select-enable-clipboard",
            "Whether killing and copying put the text on the system clipboard, and yanking takes in what other programs put there.",
            true,
        ),
        Variable::new(
            "face-remapping-alist",
            "How faces are remapped in the buffer, as [face, ...remapping] entries.\n\n\
             The remapping is a face name, an attribute list such as [\":height\", 1.2], or several of these, \
             the first winning, where the face's own name means the face itself: [\"default\", [\":height\", 1.2], \"default\"] \
             shows the buffer's text a fifth larger, as text-scale-adjust does. A remapped default face lies under all the buffer's text.",
            Value::Null,
        )
        .local(),
        Variable::new(
            "buffer-invisibility-spec",
            "Which text the invisible property hides.\n\nIf true, any text whose invisible property is true is hidden. If a list, text is hidden when its invisible property names an entry: \"name\", or [\"name\", true] to show \"...\" in its place.",
            true,
        )
        .local(),
        Variable::new(
            "frame-background-mode",
            "Whether the background is \"dark\" or \"light\", for choosing face colours: a face can have colours for each.\n\nUnset, it is judged from the default face's background, as Emacs judges a frame's, so a theme's faces are drawn for the background it sets whatever the system's appearance; where no theme gives one, the graphical front end follows the system and the terminal is dark.",
            Value::Null,
        ),
        Variable::new(
            "face-near-same-color-threshold",
            "How close a face's foreground may come to its background, by color-distance, before its distant-foreground is drawn in its place, as in Emacs.\n\nA theme's lazy-highlight or region that gives only a background keeps its text readable this way.",
            Value::Number(30000.0),
        ),
        Variable::new(
            "overwrite-mode",
            "Whether typed characters replace the text after point rather than being inserted.\n\nThe command overwrite-mode, on <insert>, turns it on and off.",
            false,
        )
        .local(),
        Variable::new(
            "cursor-type",
            "How the cursor shows in the buffer's windows: t as the frame draws it, nil not at all, as menus and trees such as transient's and vundo's set it.",
            true,
        )
        .local(),
        Variable::new(
            "truncate-lines",
            "Whether long lines are cut off at the window's edge rather than continued on the next screen line.\n\nWhen on, the window scrolls sideways to keep point in view. The command toggle-truncate-lines changes it.",
            false,
        )
        .local(),
        Variable::new(
            "completion-styles",
            "How minibuffer input matches what it completes to, as a list of styles tried in order until one matches.\n\n\
             basic matches names that start with the input. partial-completion matches each word of the input, \
             up to a -, _, / or ., against the start of a word in turn, so f-f matches find-file. substring \
             matches names containing the input, and flex names containing its characters in order.",
            Value::List(["basic", "partial-completion", "emacs22"].map(|s| Value::Str(s.into())).to_vec()),
        ),
        Variable::new(
            "switch-to-buffer-preserve-window-point",
            "Whether switch-to-buffer shows a buffer where the window last showed it, with its point there.\n\n\
             t does whenever the window showed the buffer before, already-displayed only if another window shows it now, and nil never does: the window shows it at the buffer's point.",
            true,
        ),
        Variable::new(
            "enable-recursive-minibuffers",
            "Whether a command can use the minibuffer while it is open, as M-x does run from the minibuffer: the new prompt opens inside the open one, which waits until it is done.",
            false,
        ),
        Variable::new("history-length", "How many earlier answers each minibuffer history keeps.", 100.0),
        Variable::new(
            "completion-category-defaults",
            "The completion styles kinds of completion try before completion-styles, as [category, styles] pairs: buffer names match by substring too, and a project's files only by substring.",
            Value::List(vec![
                Value::List(vec![Value::Str("buffer".into()), Value::List(vec![Value::Str("basic".into()), Value::Str("substring".into())])]),
                Value::List(vec![Value::Str("project-file".into()), Value::List(vec![Value::Str("substring".into())])]),
            ]),
        ),
        Variable::new(
            "completion-category-overrides",
            "Completion styles for kinds of completion, as completion-category-defaults has them, that win over those.",
            Value::List(Vec::new()),
        ),
        Variable::new("completion-ignore-case", "Whether minibuffer completion ignores the case of letters.", false),
        Variable::new(
            "delete-by-moving-to-trash",
            "Whether deleting files and directories moves them to the system's trash, from where they can be put back. E8 turns it on, where Emacs leaves it off.",
            true,
        ),
        Variable::new(
            "user-emacs-directory",
            "The directory E8's configuration and its saved state are in, such as recentf's list of recent files: ~/.config/e8 unless E8_CONFIG_DIR or XDG_CONFIG_HOME say otherwise. Nil when there is none, as in tests.",
            Value::Bool(false),
        ),
        Variable::new(
            "e8-version",
            "The version of E8 that is running, as Emacs's emacs-version: a package's manifest names the oldest it runs on.",
            Value::Str(env!("CARGO_PKG_VERSION").to_string()),
        ),
        Variable::new(
            "invocation-directory",
            "The directory of the program that is running, ending in a slash, as Emacs's invocation-directory: where e8-mcp is beside e8, in a release or E8.app.",
            invocation().0,
        ),
        Variable::new("invocation-name", "The name of the program that is running, without its directory, as Emacs's invocation-name.", invocation().1),
        Variable::new(
            "e8-mcp-socket",
            "The socket this E8 answers e8-mcp on, so an agent can use it (`e8-mcp --socket FILE`), or nil when it answers none, as in batch mode or when another E8 already listens.",
            false,
        ),
        Variable::new(
            "agent-buffer",
            "Whether this buffer is a conversation with an agent, as *agent* and agent-shell's are: an agent's tools act in another window, never in one showing it.",
            false,
        )
        .local(),
        Variable::new(
            "noninteractive",
            "Whether E8 runs without a frame, as `e8 --batch` does, with messages printed to standard error, as Emacs's noninteractive.",
            false,
        ),
        Variable::new(
            "load-path",
            "The directories `e8.require` looks in for a package that does not ship with E8, NAME.ts for the feature NAME, as Emacs's require looks along load-path: the packages directory of user-emacs-directory.",
            Value::List(Vec::new()),
        ),
        Variable::new(
            "deactivate-mark",
            "Set to nil by a command, after the changes it makes, to keep the region active, which a change otherwise deactivates at the command's end.",
            Value::Null,
        ),
        Variable::new(
            "global-mark-ring-max",
            "How many places the global mark ring keeps, one for each buffer the mark was set in, newest first.",
            Value::Number(16.0),
        ),
        Variable::new(
            "inhibit--record-char",
            "Whether keys typed in this buffer are left out of recent-keys, as a password prompt's are.",
            Value::Bool(false),
        )
        .local(),
        Variable::new(
            "inhibit-quit",
            "Non-nil inhibits C-g quitting from happening immediately. Note that `quit-flag' will still be set by typing C-g, so a quit will be signaled as soon as `inhibit-quit' is nil. To prevent this happening, set `quit-flag' to nil before making `inhibit-quit' nil.",
            Value::Bool(false),
        ),
        Variable::new(
            "inhibit-read-only",
            "Whether to ignore read-only buffers and text: t ignores both, and a list lets through text whose read-only property is one of its values. Bind it with letBind around code that writes into a read-only buffer.",
            Value::Bool(false),
        ),
        Variable::new(
            "parse-sexp-lookup-properties",
            "Whether scanning sexps and comments reads a character's syntax-table property, a descriptor such as \".\", before the syntax table.",
            Value::Bool(false),
        )
        .local(),
        Variable::new(
            "syntax-propertize-function",
            "A function the mode gives, called with a start and an end to put syntax-table properties on the text there, before it is scanned, as Emacs's syntax-propertize calls it.",
            Value::Null,
        )
        .local(),
        Variable::new(
            "line-prefix",
            "A string shown at the start of each line, before its text, unless the text there has a line-prefix property of its own. Org's indent mode uses it.",
            Value::Null,
        )
        .local(),
        Variable::new(
            "wrap-prefix",
            "A string shown at the start of each row a long line continues on, unless the text has a wrap-prefix property of its own; it takes room from the row.",
            Value::Null,
        )
        .local(),
        Variable::new(
            "yank-excluded-properties",
            "The text properties yanking leaves out of what it inserts, or t for all of them, as Emacs's insert-for-yank removes them.",
            Value::List(["category", "field", "follow-link", "fontified", "font-lock-face", "help-echo", "intangible", "invisible", "keymap", "local-map", "mouse-face", "read-only", "yank-handler"].into_iter().map(Value::from).collect()),
        ),
        Variable::new(
            "kill-read-only-ok",
            "Whether killing read-only text only says it was copied to the kill ring, rather than signalling an error.",
            Value::Bool(false),
        ),
        Variable::new(
            "inhibit-modification-hooks",
            "Whether changes to the text run no before-change-functions or after-change-functions. Those functions run with it on.",
            Value::Bool(false),
        ),
        Variable::new(
            "default-directory",
            "Where the buffer looks up relative file names, as a directory name ending in /. Each buffer has its own, as in Emacs: a new buffer takes the current buffer's, a buffer visiting a file has its file's directory unless it sets another, and nil means the directory E8 started in. Dired sets it to the directory it lists.",
            Value::Bool(false),
        )
        .local()
        .permanent(),
        Variable::new(
            "read-file-name-completion-ignore-case",
            "Whether completing file names ignores the case of letters: on where the file system does, as on macOS and Windows.",
            cfg!(any(target_os = "macos", target_os = "windows")),
        ),
        Variable::new("read-buffer-completion-ignore-case", "Whether completing buffer names ignores the case of letters.", false),
        Variable::new(
            "completion-ignored-extensions",
            "Endings of file names that completion lists leave out, such as icomplete's: compiled files, backups, and version control directories.",
            Value::List(
                [
                    ".o", "~", ".bin", ".lbin", ".so", ".a", ".ln", ".blg", ".bbl", ".elc", ".lof", ".glo", ".idx", ".lot",
                    ".svn/", ".hg/", ".git/", ".bzr/", "CVS/", "_darcs/", "_MTN/", ".fmt", ".tfm", ".class", ".fas", ".lib",
                    ".mem", ".x86f", ".sparcf", ".dfsl", ".pfsl", ".d64fsl", ".p64fsl", ".lx64fsl", ".lx32fsl", ".dx64fsl",
                    ".dx32fsl", ".fx64fsl", ".fx32fsl", ".sx64fsl", ".sx32fsl", ".wx64fsl", ".wx32fsl", ".fasl", ".ufsl",
                    ".fsl", ".dxl", ".lo", ".la", ".gmo", ".mo", ".toc", ".aux", ".cp", ".fn", ".ky", ".pg", ".tp", ".vr",
                    ".cps", ".fns", ".kys", ".pgs", ".tps", ".vrs", ".pyc", ".pyo",
                ]
                .map(|s| Value::Str(s.into()))
                .to_vec(),
            ),
        ),
        Variable::new("ring-bell-function", "A function `ding` calls instead of ringing the bell, or nil to ring it.", Value::Null),
        Variable::new("visible-bell", "Whether the bell flashes the frame rather than sounding.", false),
        Variable::new(
            "e8-startup-lattice",
            "Whether the graphical window draws E8's lattice faintly behind the text when it opens, fading it away after a few seconds or at the first key or click. Set it to nil in init.ts to turn it off; inhibit-startup-screen set to t turns it off too.",
            true,
        ),
        Variable::new(
            "inhibit-startup-screen",
            "Whether to show nothing at startup, as Emacs's inhibit-startup-screen: E8 has no startup screen, so t only turns off the lattice the graphical window draws when it opens (e8-startup-lattice). inhibit-splash-screen and inhibit-startup-message, set to t, do the same.",
            false,
        ),
        Variable::new("overlay-arrow-position", "Marker for where to display an arrow on top of the buffer text. This must be the beginning of a line in order to work. See also `overlay-arrow-string'.", Value::Null),
        Variable::new("overlay-arrow-string", "String to display as an arrow in text-mode frames. See also `overlay-arrow-position'.", "=>"),
        Variable::new(
            "overlay-arrow-variable-list",
            "List of variables (symbols) which hold markers for overlay arrows. The symbols on this list are examined during redisplay to determine where to display overlay arrows.",
            Value::List(vec![Value::Symbol("overlay-arrow-position".into())]),
        ),
        Variable::new("indicate-empty-lines", "Visually indicate unused (\"empty\") screen lines after the buffer end. If non-nil, a bitmap is displayed in the left fringe of a window on graphical displays for each screen line that doesn't correspond to any buffer text, or in the right fringe if the value is `right'.", false).local(),
        Variable::new(
            "indicate-buffer-boundaries",
            "Visually indicate buffer boundaries and scrolling. If non-nil, the first and last line of the buffer are marked in the fringe of a window on graphical displays with angle bitmaps, or if the window can be scrolled, the top and bottom line of the window are marked with up and down arrow bitmaps. If value is `left' or `right', both angle and arrow bitmaps are displayed in the left or right fringe. An alist of (INDICATOR . POSITION) with the indicators `top', `bottom', `up', `down' and t (any other) places each on the `left' or `right', or nowhere for nil; any other value puts the angles on the left and no arrows.",
            Value::Null,
        )
        .local(),
        Variable::new(
            "fringe-indicator-alist",
            "Mapping from logical to physical fringe indicator bitmaps. The value is an alist of (INDICATOR . BITMAPS) where INDICATOR is `truncation', `continuation', `overlay-arrow', `top', `bottom', `top-bottom', `up', `down', `empty-line' or `unknown', and BITMAPS is a bitmap for both fringes, or a list (LEFT RIGHT [LEFT1 RIGHT1]) with the bitmaps for the left and right fringe and for a partial last line, t meaning the default's.",
            Value::List(
                [
                    vec!["truncation", "left-arrow", "right-arrow"],
                    vec!["continuation", "left-curly-arrow", "right-curly-arrow"],
                    vec!["overlay-arrow", "right-triangle"],
                    vec!["up", "up-arrow"],
                    vec!["down", "down-arrow"],
                    vec!["top", "top-left-angle", "top-right-angle"],
                    vec!["bottom", "bottom-left-angle", "bottom-right-angle", "top-right-angle", "top-left-angle"],
                    vec!["top-bottom", "left-bracket", "right-bracket", "top-right-angle", "top-left-angle"],
                    vec!["empty-line", "empty-line"],
                    vec!["unknown", "question-mark"],
                ]
                .into_iter()
                .map(|entry| Value::List(entry.into_iter().map(|s| Value::Symbol(s.into())).collect()))
                .collect(),
            ),
        )
        .local(),
        Variable::new("left-margin-width", "Columns of left margin a window showing the buffer has, beside its text, for `(margin left-margin)` display strings.", 0.0).local(),
        Variable::new("right-margin-width", "Columns of right margin a window showing the buffer has, for `(margin right-margin)` display strings.", 0.0).local(),
        Variable::new(
            "minor-mode-overriding-map-alist",
            "Keymaps a buffer uses for its minor modes in place of their own: a list of [mode, keymap], a keymap of nil meaning none. Org sets it so visual-line-mode leaves its C-a, C-e and C-k alone.",
            Value::Null,
        )
        .local(),
        Variable::new(
            "disable-point-adjustment",
            "Non-nil if the command just run asked not to have point moved out of invisible text after it, as the command loop otherwise does. Reset to nil before each command.",
            Value::Null,
        ),
        Variable::new(
            "global-disable-point-adjustment",
            "Non-nil to never move point out of invisible text after a command, as the command loop otherwise does.",
            Value::Null,
        ),
        Variable::new(
            "buffer-read-only",
            "Non-nil if this buffer is read-only: commands that change its text signal buffer-read-only, unless inhibit-read-only is set. Every buffer has its own value; C-x C-q toggles it.",
            false,
        )
        .local(),
        Variable::new(
            "buffer-undo-list",
            "The current buffer's undo history, newest first: nil between commands, a number for where point was before one, [beg, end] for text inserted there, [text, pos] for text deleted at pos (negative if point was after it), [nil, prop, value, beg, end] for a text property's old value, [apply, fn, ...args] for a function undo calls, and [t] where the buffer was unmodified. t while changes are not recorded. Setting it sets the history, t to stop recording.",
            Value::Null,
        )
        .local(),
        Variable::new(
            "max-mini-window-height",
            "The most the echo area grows to for a long minibuffer, such as a vertical list of completions: a fraction of the frame's height, or a number of lines.",
            0.25,
        ),
        Variable::new(
            "resize-mini-windows",
            "How the echo area fits what the minibuffer shows: grow-only grows it as needed until the prompt closes, and t also shrinks it.",
            Value::Str("grow-only".into()),
        ),
        Variable::new("minibuffer-history", "Earlier answers to minibuffer prompts for text, newest first.", Value::List(Vec::new())),
        Variable::new("extended-command-history", "Commands run with M-x, newest first.", Value::List(Vec::new())),
        Variable::new("goal-column", "The column C-n and C-p keep to, set with C-x C-n; nil to keep to the column they start from.", Value::Null).local(),
        Variable::new(
            "command-history",
            "Commands that read their arguments in the minibuffer or ran from M-x, newest first, each a list of the command and its arguments, which C-x ESC ESC runs again.",
            Value::List(Vec::new()),
        ),
        Variable::new("file-name-history", "File names answered in the minibuffer, newest first.", Value::List(Vec::new())),
        Variable::new("buffer-name-history", "Buffer names answered in the minibuffer, newest first.", Value::List(Vec::new())),
        Variable::new("variable-name-history", "Variable names answered in the minibuffer, newest first.", Value::List(Vec::new())),
        Variable::new("face-name-history", "Face names answered in the minibuffer, newest first.", Value::List(Vec::new())),
        Variable::new(
            "process-connection-type",
            "Whether programs started with make-process talk through a pseudo-terminal, t, or pipes, nil.",
            true,
        ),
        Variable::new(
            "default-process-coding-system",
            "How processes' output is decoded and their input encoded: a list of the two coding systems.",
            Value::List(vec![Value::Str("utf-8-unix".into()), Value::Str("utf-8-unix".into())]),
        ),
        Variable::new(
            "coding-system-for-read",
            "The coding system to read files and decode text with, if any, rather than finding it; code binds it around a call, as C-x RET c does.",
            Value::Null,
        ),
        Variable::new(
            "coding-system-for-write",
            "The coding system to write files and encode text with, if any, rather than the buffer's own; code binds it around a call, as C-x RET c does.",
            Value::Null,
        ),
        Variable::new(
            "auto-coding-functions",
            "Functions that say which coding system a file is in, asked after its coding: cookie: each is called with the file's size, auto-coding-file-name naming it, and gives a coding system or nil. E8 finds XML and HTML declarations itself, before them.",
            Value::List(Vec::new()),
        ),
        Variable::new("auto-coding-file-name", "The file auto-coding-functions are asked about, bound while they are.", Value::Null),
        Variable::new(
            "select-safe-coding-system-function",
            "The function writing a file asks whether its coding can write the text, with the region, the coding, nil and the file's name; it gives back the coding to use. mule.ts sets it to select-safe-coding-system.",
            Value::Null,
        ),
        Variable::new(
            "coding-system-require-warning",
            "Whether a coding coding-system-for-write forces is checked by select-safe-coding-system-function too, as C-x RET c binds it.",
            Value::Null,
        ),
        Variable::new("last-coding-system-used", "The coding system the last file read or written, or text decoded or encoded, used.", Value::Null),
        Variable::new(
            "file-coding-system-alist",
            "Which coding system to read and write a file in, by its name: an alist of an Emacs regexp and a coding system, a pair of them for reading and writing, or a function to call.",
            Value::List(default_file_coding_alist()),
        ),
        Variable::new(
            "auto-coding-alist",
            "Which coding system to read a file in by its name, before anything else, the file's own coding: cookie included: an alist of an Emacs regexp and a coding system.",
            Value::List(default_auto_coding_alist()),
        ),
        Variable::new(
            "system-type",
            "The kind of system E8 runs on, as Emacs names it: \"darwin\" for macOS, \"gnu/linux\", \"berkeley-unix\" for the BSDs, \"windows-nt\", or \"gnu\" elsewhere.",
            if cfg!(target_os = "macos") {
                "darwin"
            } else if cfg!(target_os = "linux") {
                "gnu/linux"
            } else if cfg!(any(target_os = "freebsd", target_os = "netbsd", target_os = "openbsd", target_os = "dragonfly")) {
                "berkeley-unix"
            } else if cfg!(windows) {
                "windows-nt"
            } else {
                "gnu"
            },
        ),
        Variable::new(
            "process-coding-system-alist",
            "Which coding systems to talk to a program in, by its name: an alist of an Emacs regexp and a coding system, a pair of them for decoding and encoding, or a function to call.",
            Value::List(Vec::new()),
        ),
        Variable::new(
            "network-coding-system-alist",
            "Which coding systems to talk over a network connection in, by its service name or port: an alist of an Emacs regexp or a port number and a coding system, a pair of them, or a function to call.",
            Value::List(Vec::new()),
        ),
        Variable::new(
            "keyboard-coding-system",
            "How the terminal's keyboard input is decoded; set-keyboard-coding-system sets it.",
            "utf-8-unix",
        ),
        Variable::new(
            "terminal-coding-system",
            "How text is encoded for the terminal's display; set-terminal-coding-system sets it.",
            "utf-8-unix",
        ),
        Variable::new(
            "inhibit-field-text-motion",
            "Whether motion commands and constrain-to-field ignore fields, the stretches of text with one `field` property.",
            false,
        ),
        Variable::new(
            "text-property-default-nonsticky",
            "Text properties that characters inserted after them do not take on, unless `rear-nonsticky` says otherwise: an alist of the property and t.",
            Value::List(
                ["syntax-table", "display", "composition", "cursor"]
                    .into_iter()
                    .map(|p| Value::List(vec![Value::Symbol(p.into()), Value::Bool(true)]))
                    .collect(),
            ),
        )
        .local(),
        Variable::new(
            "case-fold-search",
            "Whether searches match upper and lower case letters to each other.",
            true,
        )
        .local(),
        Variable::new(
            "search-upper-case",
            "Whether an upper case letter in a search string typed interactively makes that search match case exactly: not-yanks, the default, as t except that isearch lowercases text yanked into its string first.",
            Value::Str("not-yanks".into()),
        ),
        Variable::new(
            "line-move-visual",
            "Whether C-n and C-p move by screen lines where long lines are continued, rather than by lines of text.",
            true,
        ),
        Variable::new(
            "word-wrap",
            "Whether continued lines break at spaces and tabs rather than in the middle of a word.\n\nvisual-line-mode turns it on.",
            false,
        )
        .local(),
        Variable::new(
            "buffer-file-coding-system",
            "How the visited file's text is written as bytes: its charset and line ends, such as utf-8-unix or undecided-dos.\n\nVisiting a file sets it to what the file uses, and saving writes it that way.",
            "utf-8-unix",
        )
        .local()
        .permanent(),
        Variable::new(
            "parse-sexp-ignore-comments",
            "Whether moving over balanced expressions skips comments, as programming modes set it.",
            false,
        )
        .local(),
        Variable::new(
            "make-backup-files",
            "Whether the first save of a file in a session keeps the old file as a backup, name~ beside it.\n\nFiles in the temporary directory are not backed up.",
            true,
        ),
        Variable::new(
            "backup-by-copying",
            "Whether backups are made by copying the old file, rather than renaming it and writing a new one. Files with more than one hard link are always copied.",
            false,
        ),
        Variable::new(
            "file-precious-flag",
            "Whether saving writes a new file and then renames it over the old one, so a failed save cannot leave the file half written. It breaks hard links.",
            false,
        ),
        Variable::new(
            "auto-save-default",
            "Whether buffers visiting files auto-save, to #name# beside the file.",
            true,
        ),
        Variable::new(
            "auto-save-interval",
            "How many keys typed between auto-saves. 0 turns off auto-saving by keys.",
            300.0,
        ),
        Variable::new(
            "auto-save-timeout",
            "How many seconds idle before auto-saving. 0 turns off auto-saving when idle.",
            30.0,
        ),
        Variable::new(
            "auto-fill-function",
            "The command typing a space or newline runs to break the line, when Auto Fill mode is on; nil when it is off. Each buffer has its own.",
            Value::Null,
        )
        .local(),
        Variable::new(
            "delete-auto-save-files",
            "Whether saving a buffer deletes its auto-save file.",
            true,
        ),
        Variable::new(
            "truncate-partial-width-windows",
            "Windows narrower than this many columns that share the frame's width with others truncate lines, whatever truncate-lines says.\n\nnil leaves it to truncate-lines, as visual-line-mode makes it in its buffer, and any other non-nil value truncates lines in every window that shares the frame's width.",
            50.0,
        ),
    ] {
        ed.define_variable(var);
    }
    crate::image::define_variables(ed);
    crate::scroll::define_variables(ed);
    crate::users::define_variables(ed);
    crate::mouse::define_variables(ed);
    ed.define_variable(Variable::new(
        "use-dialog-box-override",
        "Set while a command should ask in a dialog box however it was invoked, as a package forcing one binds it.",
        Value::Null,
    ));
    ed.define_variable(Variable::new(
        "use-dialog-box",
        "Whether a question a command asks with the mouse, or from a menu, is asked in a dialog box rather than the echo area.",
        Value::Bool(true),
    ));
    ed.define_variable(Variable::new(
        "menu-bar-final-items",
        "The menus of the menu bar that go at its right end, by the symbol that names them, as `help-menu` does.",
        Value::List(vec![Value::Symbol("help-menu".into())]),
    ));
    // The other names ns-win.el gives the Mac's modifier variables, which
    // configs ported from Emacs set, as (setq mac-option-modifier nil).
    // mac-control-modifier, mac-right-control-modifier and
    // mac-function-modifier wait for the variables they name.
    for (alias, base) in [
        ("ns-option-modifier", "ns-alternate-modifier"),
        ("ns-right-option-modifier", "ns-right-alternate-modifier"),
        ("mac-option-modifier", "ns-option-modifier"),
        ("mac-right-option-modifier", "ns-right-option-modifier"),
        ("mac-command-modifier", "ns-command-modifier"),
        ("mac-right-command-modifier", "ns-right-command-modifier"),
    ] {
        ed.defvaralias(alias, base).expect("the aliases make no loop");
    }
    ed.define_variable(Variable::new(crate::modes::GLOBAL_MAP, "The keymap that applies everywhere, after the minibuffer's and the modes' keymaps.", Value::Keymap(ed.global_map)));
    ed.define_variable(Variable::new(crate::modes::MINIBUFFER_MAP, "The keymap while a prompt is open, before the modes' and the global keymap.", Value::Keymap(ed.minibuffer_map)));
    for (name, doc) in [
        ("post-self-insert-hook", "Run after typing a character inserts it, as electric-pair-mode and electric-indent-mode use."),
        ("pre-command-hook", "Run before each command that keys run. A function can change this-command, and that command runs instead."),
        ("post-command-hook", "Run after each command that keys run."),
        ("window-configuration-change-hook", "Run when a frame's windows change: one is split, deleted, resized or shows another buffer."),
        ("menu-bar-update-hook", "Run before the menu bar is laid out again, for menus whose items change, as the Buffers menu's do."),
        ("minibuffer-setup-hook", "Run when a prompt opens, in the minibuffer."),
        ("minibuffer-exit-hook", "Run when a prompt closes, in the minibuffer, before the answer is used."),
        (
            "jit-lock-functions",
            "Called with a start and an end to fontify that stretch of whole lines, just before it is shown. A major mode adds its function here, buffer-locally, and the function puts face and other properties on the text. Editing a line refontifies it and everything after it.",
        ),
        (
            "before-change-functions",
            "Called before each change to the text with where the stretch about to change starts and ends: an insertion's start and end are where it goes. Changes the functions make do not call them again.",
        ),
        (
            "after-change-functions",
            "Called after each change to the text with where the new text starts and ends and how long the old text was: an insertion has an old length of 0, a deletion starts and ends where the text went. Changes the functions make do not call them again.",
        ),
        ("find-file-hook", "Run after visiting a file, once its major mode is chosen."),
        ("kill-buffer-hook", "Run in a buffer just before it is killed."),
        ("kill-emacs-hook", "Run when E8 exits, as C-x C-c does."),
        ("before-init-hook", "Run once E8 has loaded its packages, before it loads init.ts, even with -q."),
        ("after-init-hook", "Run once E8 has started and loaded init.ts, before it visits the files it was given."),
        ("emacs-startup-hook", "Run after after-init-hook, once E8 has started and loaded init.ts."),
        (
            "delayed-warnings-hook",
            "Run to show the warnings in delayed-warnings-list, when the command loop starts and after each command: collapse-delayed-warnings and display-delayed-warnings.",
        ),
        ("before-save-hook", "Run before saving a buffer to its file."),
        ("after-save-hook", "Run after saving a buffer to its file."),
        ("auto-save-hook", "Run in the current buffer before auto-saving the buffers that changed."),
        ("change-major-mode-hook", "Run before a major mode clears the buffer's own variables."),
        ("after-change-major-mode-hook", "Run after a major mode and its hooks have run."),
        ("after-set-visited-file-name-hook", "Run after set-visited-file-name changes the file a buffer visits."),
    ] {
        ed.define_hook(name, doc);
    }
}

/// The running program's directory, with a slash at its end, and its name,
/// for invocation-directory and invocation-name; nil for each if unknown.
fn invocation() -> (Value, Value) {
    match std::env::current_exe() {
        Ok(path) => {
            let dir = path.parent().map(|d| format!("{}/", d.display()));
            let name = path.file_name().map(|n| n.to_string_lossy().into_owned());
            (dir.map_or(Value::Bool(false), Value::Str), name.map_or(Value::Bool(false), Value::Str))
        }
        Err(_) => (Value::Bool(false), Value::Bool(false)),
    }
}

/// Emacs's default file-coding-system-alist: compressed files read as
/// bytes, Lisp in UTF-8, and XML, PO and LaTeX files by functions that read
/// what the file says.
fn default_file_coding_alist() -> Vec<Value> {
    let both = |re: &str, c: &str| Value::List(vec![Value::Str(re.into()), Value::Str(c.into()), Value::Str(c.into())]);
    let one = |re: &str, c: &str| Value::List(vec![Value::Str(re.into()), Value::Str(c.into())]);
    vec![
        both("\\.tzst\\'", "no-conversion"),
        both("\\.zst\\'", "no-conversion"),
        both("\\.dz\\'", "no-conversion"),
        both("\\.txz\\'", "no-conversion"),
        both("\\.xz\\'", "no-conversion"),
        both("\\.lzma\\'", "no-conversion"),
        both("\\.lz\\'", "no-conversion"),
        both("\\.g?z\\'", "no-conversion"),
        both("\\.\\(?:tgz\\|svgz\\|sifz\\)\\'", "no-conversion"),
        both("\\.tbz2?\\'", "no-conversion"),
        both("\\.bz2\\'", "no-conversion"),
        both("\\.Z\\'", "no-conversion"),
        one("\\.elc\\'", "utf-8-emacs"),
        one("\\.el\\'", "prefer-utf-8"),
        one("\\.utf\\(-8\\)?\\'", "utf-8"),
        one("\\.xml\\'", "xml-find-file-coding-system"),
        Value::List(vec![Value::Str("\\(\\`\\|/\\)loaddefs.el\\'".into()), Value::Str("raw-text".into()), Value::Str("raw-text-unix".into())]),
        both("\\.tar\\'", "no-conversion"),
        one("\\.po[tx]?\\'\\|\\.po\\.", "po-find-file-coding-system"),
        one("\\.\\(tex\\|ltx\\|dtx\\|drv\\)\\'", "latexenc-find-file-coding-system"),
        Value::List(vec![Value::Str(String::new()), Value::Str("undecided".into()), Value::Null]),
    ]
}

/// Emacs's default auto-coding-alist: archives, programs, compressed files,
/// images and PDFs read as bytes, and auto-save files in Emacs's own UTF-8.
fn default_auto_coding_alist() -> Vec<Value> {
    let one = |re: &str, c: &str| Value::List(vec![Value::Str(re.into()), Value::Str(c.into())]);
    vec![
        one("\\.\\(arc\\|zip\\|lzh\\|lha\\|zoo\\|[jew]ar\\|xpi\\|rar\\|7z\\|squashfs\\|ARC\\|ZIP\\|LZH\\|LHA\\|ZOO\\|[JEW]AR\\|XPI\\|RAR\\|7Z\\|SQUASHFS\\)\\'", "no-conversion-multibyte"),
        one("\\.\\(exe\\|EXE\\)\\'", "no-conversion"),
        one("\\.\\(sx[dmicw]\\|odt\\|tar\\|t[bg]z\\)\\'", "no-conversion"),
        one("\\.\\(gz\\|Z\\|bz\\|bz2\\|xz\\|gpg\\)\\'", "no-conversion"),
        one("\\.\\(jpe?g\\|png\\|gif\\|tiff?\\|p[bpgn]m\\)\\'", "no-conversion"),
        one("\\.pdf\\'", "no-conversion"),
        one("/#[^/]+#\\'", "utf-8-emacs-unix"),
    ]
}
